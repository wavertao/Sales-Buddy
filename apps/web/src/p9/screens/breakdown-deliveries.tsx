import { ASSESSMENT_LABEL, delivered, deliveryPhase } from '../../../../../packages/contracts/bid-delivery';
import React from 'react';
import { TENDER_CATEGORIES, type TenderParseResult } from '../../../../../packages/contracts/tender';
import { TenderBreakdown, type WorkItem } from '../../tender/TenderBreakdown';
import type { DeliveryEditor } from './delivery';

export function deliveryWorkItems(editor: DeliveryEditor, parsed: WorkItem[]): WorkItem[] {
  const linked = new Set<string>();
  const rows = editor.board.stages.flatMap(stage => stage.tasks.map(task => {
    const item = parsed.find(w => w.id === (task.bidItemId || task.recordId));
    if (item) linked.add(item.id);
    const label = TENDER_CATEGORIES.find(c => c.label === task.category || c.key === task.category)?.label;
    const category = label || (/报价|价格/.test(task.title) ? '价格' : stage.key === 'commercial' ? '商务' : stage.key === 'stage-5' ? '技术' : '交付');
    return {
      ...item, id: task.id, title: task.title, category: item?.category || category,
      // 016：状态显示到「待指派 / 待评估 / 有风险」，评估结论悬停可看
      assigneeRole: task.assigned ? task.owner : '待指派', end: task.due,
      status: delivered(task) ? '已完成' : task.assessment?.verdict === 'risk' && !['待指派','待评估'].includes(deliveryPhase(task)) ? '有风险' : deliveryPhase(task),
      assessmentNote: task.assessment ? ASSESSMENT_LABEL[task.assessment.verdict] + (task.assessment.note ? '：' + task.assessment.note : '') + '（' + task.assessment.by + '）' : undefined,
      sourceClause: task.requirement,
      deliverable: task.output, side: task.side, stage: stage.name,
      openTodo: () => editor.openTodo(task.id)
    };
  }));
  return [...rows, ...parsed.filter(w => !linked.has(w.id))];
}

const emptyResult = { items: [], workItems: [], stats: { byCategory: {}, risks: { high: 0 } } } as unknown as TenderParseResult;

export function ProjectBreakdown({ editor, intake }: { editor: DeliveryEditor; intake: React.ReactNode }) {
  const [sub, setSub] = React.useState('拆标分解表');
  const items = deliveryWorkItems(editor, []);
  return <div className="p9-docs-live tb-page">
    <div className="tb-subtabs"><nav>
      {['拆标分解表', '解析概况', '已排除'].map(name => <button type="button" key={name} className={name===sub?'on':''} onClick={()=>setSub(name)}>{name}{name==='拆标分解表' && <span>{items.length}</span>}{name==='已排除' && <span>0</span>}</button>)}
    </nav><div className="tb-subtabs-right"><button type="button" className="p9-btn kind-outline size-sm" onClick={()=>setSub('解析概况')}>招标文件</button></div></div>
    <div className="tb-tabbody">
      {sub==='拆标分解表' && <TenderBreakdown result={emptyResult} items={items} excludedCount={0} unparsed={
        <div className="tb-unparsed"><b>还没有解析招标文件</b><span>下面是交付计划模板里的交付物，暂时没有挂客户需求。解析后，需求会自动归到对应交付物下。</span>
          <button type="button" className="p9-btn kind-primary size-sm" onClick={()=>setSub('解析概况')}>上传招标文件</button></div>}/>}
      {sub==='解析概况' && intake}
      {sub==='已排除' && <div className="tb-empty">暂无已排除条款</div>}
    </div>{editor.settings}
  </div>;
}
