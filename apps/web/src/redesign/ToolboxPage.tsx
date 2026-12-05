import React from 'react';
import {BookOpen,Brain,ClipboardList,Compass,Database,FolderKanban,FolderOpen,Layers,MessagesSquare,Presentation,ScanSearch,Sparkles} from 'lucide-react';
import {type Ctx} from './context';
import {useIsMobile} from './context';
import {PcToolCard,ToolCard} from './blocks';
import {MobileHeader} from './chrome';

export const TOOLS = [
  {id: 'spaces', name: '项目空间', icon: FolderKanban, desc: '以客户项目为单位汇总资料、待办与协同记录', meta: '项目资料 · 待办 · 协同记录'},
  {id: 'advisor', name: '赢单领航员', icon: Sparkles, desc: '定方向、识风险、递资源，围绕单个商机推进', meta: '仅关联具体商机'},
  {id: 'meetings', name: '关键会晤赋能', icon: Presentation, desc: '会前准备、素材匹配与会后纪要', meta: '会前准备 · 会后纪要'},
  {id: 'materials', name: '个人素材库', icon: FolderOpen, desc: '面客 PPT 与资料，按项目复用', meta: '面客 PPT · 资料库'},
  {id: 'knowledge', name: '储能知识库', icon: BookOpen, desc: '销售活动指引、案例与面客资料', meta: '活动指引 · 案例'},
  {id: 'stages', name: '阶段作战手册', icon: Layers, desc: 'S0—S8 的进入条件、关键活动与通过标准', meta: 'S0—S8 全阶段'},
  {id: 'memory', name: '记忆管理', icon: Brain, desc: '客户与项目的长期记忆、版本与校验', meta: '长期记忆 · 版本'},
  {id: 'crmData', name: '客户 360 / CRM 数据', icon: Database, desc: '客户、线索、商机、活动的集中回查', meta: '业务记录集中回查'},
  {id: 'p9', name: '投标全流程', icon: ClipboardList, desc: '投标计划、澄清、评审与提交检查', meta: '计划 · 澄清 · 评审'},
  {id: 'tender', name: '标书解析', icon: ScanSearch, desc: '上传招标文件，拆分条款与清单', meta: '拆标 · 条款清单'},
  {id: 'logs', name: '对话日志', icon: MessagesSquare, desc: '历史会话留痕与复盘', meta: '会话留痕 · 复盘'},
];

export function ToolboxPage({ctx}: {ctx: Ctx}) {
  const mobile = useIsMobile();
  if (!mobile) return <>
    <div className="sb-pcheader">
      <div className="l"><h1>工具箱</h1><span className="desc">销售工作所需的全部能力</span></div>
    </div>
    <div style={{padding: '0 20px 20px', overflow: 'auto'}}>
      <div className="sb-pctools">
        {TOOLS.map(tool => <PcToolCard key={tool.id} tool={tool} onClick={() => ctx.openLegacy(tool.id)}/>)}
      </div>
    </div>
  </>;
  return <div className="sb-mcontent">
    <MobileHeader ctx={ctx} title="工具箱"/>
    <div className="sb-tools">
      {TOOLS.map(tool => <ToolCard key={tool.id} tool={tool} onClick={() => ctx.openLegacy(tool.id)}/>)}
    </div>
  </div>;
}
