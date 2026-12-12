// P9 投标全流程入口：按 view 切换 列表 / 商机 / 详情（11 个 Tab）/ 移动端，弹窗与提示统一在这里挂载。
import React from 'react';
import './p9.css';
import * as D from './demo';
import type { Api } from './live';
import { P9Provider, useP9 } from './store';
import { DetailHeader, Dock } from './shell';
import { Btn, Toast } from './ui';
import { BidList, EntryModals, OppBids } from './screens/list';
import { Cockpit } from './screens/cockpit';
import { AdvanceModal, Basic, RollbackModal, RoundEditModal, RoundModal, Strategy } from './screens/basic';
import { Plan } from './screens/plan';
import { TaskPages } from './screens/docs';
import { Files, Meetings } from './screens/meetings';
import { ClarCommentModal, CommentModal, CompleteModal } from './screens/todos';
import { Bafo, Review, Submit } from './screens/submit';
import { Mobile } from './screens/mobile';
import { AlertTriangle, Clock3, Inbox, LoaderCircle, RefreshCw, Sparkles } from 'lucide-react';

function Detail() {
  const { bid, tab, modal, meetingId, dockOpen, setDockOpen } = useP9();
  const body = {
    cockpit: <Cockpit key={bid.id} />, basic: <Basic />, strategy: <Strategy key={bid.id} />, plan: <Plan key={bid.id} />, docs: <TaskPages key={bid.id} section="docs"/>, meetings: <Meetings />,
    files: <Files key={bid.id} />, todos: <TaskPages key={bid.id} section="todos"/>, submit: <Submit />, bafo: <Bafo />, review: <Review />,
  }[tab];
  // 会议详情顶栏右侧显示会议时间（设计稿 P9.5.2）
  const right = tab === 'meetings' && meetingId ? <>
    <span className="p9-time-pill is-gray"><Clock3 size={11} />10-25 10:00–11:20</span>
    <button type="button" className={'p9-ai-btn' + (dockOpen ? ' is-on' : '')} onClick={() => setDockOpen(!dockOpen)}><Sparkles size={13} />和纵横对话</button>
  </> : undefined;
  return (
    <div className="p9-page">
      <main className="p9-main">
        <DetailHeader right={right} />
        <div className="p9-work">
          <div className={'p9-body is-' + tab}>{body}</div>
          {!bid.deliveryOnly && (tab === 'cockpit' ? <Dock variant="cockpit" initial={D.COCKPIT_CHAT} key="cockpit" /> : <Dock key="default" />)}
        </div>
      </main>
      {modal?.kind === 'advance' && <AdvanceModal />}
      {modal?.kind === 'rollback' && <RollbackModal to={modal.to} />}
      {modal?.kind === 'round' && <RoundModal dir={modal.dir} />}
      {modal?.kind === 'roundEdit' && <RoundEditModal roundNo={modal.roundNo} />}
      {modal?.kind === 'clarComment' && <ClarCommentModal clarId={modal.clarId} />}
      {modal?.kind === 'complete' && <CompleteModal todoId={modal.todoId} />}
      {modal?.kind === 'comment' && <CommentModal todoId={modal.todoId} />}
      {(modal?.kind === 'create' || modal?.kind === 'created') && <EntryModals />}
    </div>
  );
}

/** 读取中、读取失败、没有可查看的投标：都不显示演示数据 */
function ListStatus() {
  const { listState, listError, reloadList, exit, toast } = useP9();
  const box = (icon: React.ReactNode, title: string, text: string, actions: React.ReactNode) => (
    <div className="p9-root"><div className="p9-status-page"><div className="p9-status-card">{icon}<b>{title}</b><p>{text}</p><div className="p9-status-actions">{actions}</div></div></div><Toast text={toast} /></div>
  );
  if (listState === 'loading') return box(<LoaderCircle size={22} className="spin" />, '正在读取投标…', '', null);
  if (listState === 'error') return box(<AlertTriangle size={22} />, '投标列表读取失败', listError, <><Btn kind="primary" icon={RefreshCw} onClick={reloadList}>重试</Btn><Btn onClick={() => exit('advisor')}>返回工作空间</Btn></>);
  return box(<Inbox size={22} />, '你还没有可查看的投标', '投标按客户和团队授权可见。需要参与某个投标，请联系投标负责人或主管把你加入投标团队。', <Btn onClick={() => exit('advisor')}>返回工作空间</Btn>);
}

function Router() {
  const { view, toast, listState, bids } = useP9();
  if (listState !== 'ready' || !bids.length) return <ListStatus />;
  return (
    <div className="p9-root">
      {view === 'list' && <BidList />}
      {view === 'opp' && <OppBids />}
      {view === 'detail' && <Detail />}
      {view === 'mobile' && <Mobile />}
      <Toast text={toast} />
    </div>
  );
}

export function P9App({ api, user, onExit }: { api: Api; user: any; onExit: (page: string) => void }) {
  return <P9Provider api={api} user={user} onExit={onExit}><Router /></P9Provider>;
}
