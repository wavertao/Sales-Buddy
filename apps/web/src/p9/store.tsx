import type { PersonalTaskFilter } from './project-todos';
import type { NodeTransition } from '../../../../packages/contracts/p9';
import type { ArchiveTarget } from '../../../../packages/contracts/delivery-archive';
// P9 页面状态：路由（列表 / 商机 / 详情 / 移动端）、当前投标、可编辑数据与动作。
// 投标列表只来自后端：读不到时显示读取失败，没有可查看的投标时显示空态，不再用设计稿演示数据顶替。
// 动作先更新本地状态（界面立即响应），再调用对应接口；接口失败给出提示。
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import * as D from './demo';
import type { Api, LiveBundle } from './live';
import { loadBundle, loadList } from './live';

export type View = 'list' | 'opp' | 'detail' | 'mobile';
export type Tab = 'cockpit' | 'basic' | 'strategy' | 'plan' | 'docs' | 'meetings' | 'files' | 'todos' | 'submit' | 'bafo' | 'review';
export const TABS: [Tab, string, boolean?][] = [
  ['cockpit', '作战室'], ['basic', '基本信息'], ['strategy', '投标策略'], ['plan', '计划', true], ['docs', '标书拆解'],
  ['meetings', '会议', true], ['files', '文件'], ['todos', '待办与澄清'], ['submit', '交标与结果'], ['bafo', '轮次对比'], ['review', '定标复盘'],
];
export type Modal = null | { kind: 'create' } | { kind: 'created'; number: string } | { kind: 'complete'; todoId: string } | { kind: 'comment'; todoId: string } | { kind: 'advance' } | { kind: 'rollback'; to: number } | { kind: 'round'; dir: 'next' | 'back' } | { kind: 'roundEdit'; roundNo: number } | { kind: 'clarComment'; clarId: string };

/** 进入下一轮弹窗的填写结果。 */
export interface RoundAdvance { name: string; dueAt: string; reason: string; final: boolean; lockPrevious: boolean; carryDeliveryTaskIds: string[] }

interface RoomTaskOrigin {
  id: string;
  expanded: boolean;
  control: 'title' | 'action';
  scroll: {element: Element; top: number}[];
}

export interface P9State {
  roomTaskOrigin: React.RefObject<RoomTaskOrigin | null>;
  api: Api; user: any; online: boolean; today: string | null;
  listState: 'loading' | 'ready' | 'error'; listError: string; reloadList: () => void;
  view: View; setView: (v: View) => void;
  tab: Tab; setTab: (t: Tab, filter?: PersonalTaskFilter) => void;
  personalFilter: PersonalTaskFilter; setPersonalFilter: (filter: PersonalTaskFilter) => void;
  archiveTarget: ArchiveTarget | null; openArchiveFolder: (target: ArchiveTarget) => void;
  bids: D.BidRow[]; bid: D.BidRow; openBid: (id: string, tab?: Tab) => void;
  live: LiveBundle | null;
  node: number; syncNode: (value: number) => void; advanceNode: (from: number, note: string) => Promise<boolean>; rollbackNode: (from: number, to: number, reason: string) => Promise<boolean>;
  rounds: D.Round[]; curRound: D.Round; roundName: (code: string) => string;
  advanceRound: (form: RoundAdvance) => Promise<void>; rollbackRound: (toRoundNo: number, reason: string) => Promise<void>;
  updateRound: (roundNo: number, patch: { name?: string; dueAt?: string; final?: boolean; locked?: boolean }) => Promise<void>;
  deleteComment: (todoId: string, index: number) => void;
  clarComments: Record<string, D.Comment[]>; commentClar: (id: string, text: string) => void; deleteClarComment: (id: string, index: number) => void;
  clarId: string | null; setClarId: (id: string | null) => void;
  answerClar: (id: string, answer: string | null) => void;
  atb: D.AtbGroup[]; setAtbField: (group: string, field: string, value: string) => void;
  todos: D.Todo[]; completeTodo: (id: string, outcome: string, note: string, file?: string) => void; commentTodo: (id: string, text: string) => void; reopenTodo: (id: string) => void;
  clars: D.Clar[];
  plan: D.PlanItem[]; setPlan: (items: D.PlanItem[]) => void;
  docsState: 'empty' | 'parsing' | 'parsed'; setDocsState: (s: 'empty' | 'parsing' | 'parsed') => void;
  meetingId: string | null; setMeetingId: (id: string | null) => void;
  todoId: string | null; setTodoId: (id: string | null) => void;
  modal: Modal; setModal: (m: Modal) => void;
  createBid: (form: { country: string; form: string; target: string; tenderSide:'AC'|'DC' }) => void;
  toast: string; notify: (text: string) => void;
  dockOpen: boolean; setDockOpen: (v: boolean) => void;
  call: (path: string, method?: string, body?: unknown) => Promise<any>;
  exit: (page: string) => void;
}

const Ctx = createContext<P9State | null>(null);
export const useP9 = () => {
  const v = useContext(Ctx);
  if (!v) throw new Error('useP9 必须在 P9Provider 内使用');
  return v;
};

export function P9Provider({ api, user, onExit, children }: { api: Api; user: any; onExit: (page: string) => void; children: React.ReactNode }) {
  const [view, setView] = useState<View>('list');
  const roomTaskOrigin = useRef<RoomTaskOrigin | null>(null);
  const [personalFilter, setPersonalFilter] = useState<PersonalTaskFilter>('我的');
  const [tab, setTabRaw] = useState<Tab>('cockpit');
  const [archiveTarget, setArchiveTarget] = useState<ArchiveTarget | null>(null);
  const [bids, setBids] = useState<D.BidRow[]>([]);
  const [bidId, setBidId] = useState('');
  const [listState, setListState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [listError, setListError] = useState('');
  const [listGen, setListGen] = useState(0);
  const reloadList = useCallback(() => setListGen((n) => n + 1), []);
  const [online, setOnline] = useState(false);
  const [today, setToday] = useState<string | null>(null);
  const [live, setLive] = useState<LiveBundle | null>(null);
  const [node, setNode] = useState(2);
  const activeBidId = useRef(bidId);
  activeBidId.current = bidId;
  const nodeRequests = useRef(new Set<string>());
  const nodeReadGeneration = useRef(0);
  const [rounds, setRounds] = useState(D.ROUNDS);
  const [atb, setAtb] = useState(D.ATB_GROUPS);
  const [todos, setTodos] = useState<D.Todo[]>([]);
  const [clars, setClars] = useState<D.Clar[]>([]);
  const [plan, setPlan] = useState(D.PLAN_ITEMS);
  const [docsState, setDocsState] = useState<'empty' | 'parsing' | 'parsed'>('parsed');
  const [meetingId, setMeetingId] = useState<string | null>(null);
  const [todoId, setTodoId] = useState<string | null>(null);
  const [modal, setModal] = useState<Modal>(null);
  const [toast, setToast] = useState('');
  const [dockOpen, setDockOpen] = useState(false); // 投标助理默认收起，点「和纵横对话」展开
  const timer = useRef<number | undefined>(undefined);

  const notify = useCallback((text: string) => {
    setToast(text);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setToast(''), 3200);
  }, []);
  const call = useCallback(async (path: string, method = 'GET', body?: unknown) => {
    if (!online) return null;
    try { return await api(path, method === 'GET' ? undefined : { method, body }); }
    catch (e) { notify('接口返回：' + (e instanceof Error ? e.message : String(e))); return null; }
  }, [api, online, notify]);

  useEffect(() => {
    let alive = true;
    setListState('loading');
    void loadList(api, user?.id).then(r => {
      if (!alive) return;
      if (!r) { setOnline(false); setListError('读取投标列表失败，请确认后端服务已启动'); setListState('error'); return; }
      setOnline(true); setToday(r.today);
      setBids(r.rows);
      setBidId((cur) => (r.rows.some((x) => x.id === cur) ? cur : r.rows[0]?.id || ''));
      setListState('ready');
    });
    return () => { alive = false; };
  }, [api, user?.id, listGen]);

  const [bundleGen, setBundleGen] = useState(0);
  useEffect(() => {
    if (!online) return;
    let alive = true;
    const readGeneration = nodeReadGeneration.current;
    void loadBundle(api, bidId, user?.id).then(b => {
      if (!alive || !b) return;
      if (readGeneration === nodeReadGeneration.current) {
        setLive(b);
        setNode(b.node);
      } else {
        setLive(previous => ({ ...b, node: previous?.node ?? b.node }));
      }
      setRounds(b.rounds.length ? b.rounds : D.ROUNDS);
      setTodos(b.todos);
      setClars(b.clars);
      if (b.plan.length) setPlan(b.plan);
    });
    return () => { alive = false; };
  }, [api, bidId, online, user?.id, bundleGen]);

  // 没有投标时 Router 只显示空态，不会渲染用到 bid 的页面
  const bid = (bids.find(b => b.id === bidId) || bids[0]) as D.BidRow;
  const setTab = useCallback((t: Tab, filter: PersonalTaskFilter = '我的') => { roomTaskOrigin.current=null; setPersonalFilter(filter); setArchiveTarget(null); setTabRaw(t); setMeetingId(null); setTodoId(null); setClarIdRaw(null); }, []);
  const openArchiveFolder = useCallback((target: ArchiveTarget) => {
    setTab('files');
    setArchiveTarget(target);
  }, [setTab]);
  const openBid = useCallback((id: string, t: Tab = 'cockpit') => {
    if (id !== bidId) {activeBidId.current = id; setModal(null); setTodos([]); setClars([]); setClarIdRaw(null); setRounds(D.ROUNDS);}
    const row = bids.find(b => b.id === id);
    roomTaskOrigin.current=null; setPersonalFilter('我的'); setArchiveTarget(null); setBidId(id); setView('detail'); setTabRaw(row?.deliveryOnly ? 'todos' : t); setMeetingId(null); setTodoId(null);
    // 新发起（节点 ①②）的投标还没有招标文件：招标文件 Tab 显示空态，计划 Tab 显示阶段级初版
    if (row) { setNode(row.node); setDocsState(row.node < 2 ? 'empty' : 'parsed'); }
  }, [bids, bidId]);

  const base = '/bids/' + encodeURIComponent(bidId);
  // 锁定轮次的任务和待办只能查看（进入下一轮时由人决定是否锁定）
  const lockedTodo = useCallback((id: string) => {
    const t = todos.find(x => x.id === id), r = t && rounds.find(x => x.no === t.round);
    if (r?.locked) { notify(`${r.no} · ${r.label} 已锁定，任务和待办只能查看`); return true; }
    return false;
  }, [todos, rounds, notify]);
  const completeTodo = useCallback((id: string, outcome: string, note: string, file?: string) => {
    if (lockedTodo(id)) return;
    const map: Record<string, D.Todo['status']> = { 已完成: '已完成', 部分完成: '部分完成', 已取消: '已取消', 需延期: '需延期' };
    const now = '刚刚';
    setTodos(ts => ts.map(t => t.id === id ? {
      ...t, status: map[outcome] || '已完成', overdue: false,
      result: { outcome, who: user?.name || '我', time: now, note, file },
      comments: [{ who: '系统', time: now, text: `${user?.name || '我'} 将待办标记为「${outcome}」，并回写计划条目 ${t.src}`, system: true }, ...t.comments],
    } : t));
    const apiOutcome = { 已完成: 'completed', 部分完成: 'partial', 已取消: 'cancelled', 需延期: 'delayed' }[outcome] || 'completed';
    void call(`${base}/todos/${encodeURIComponent(id)}/complete`, 'POST', { outcome: apiOutcome, note });
    notify(`${outcome.startsWith('已') ? outcome : '已标记「' + outcome + '」'}，已回写计划并写入今日日报`);
  }, [base, call, lockedTodo, notify, user?.name]);
  const commentTodo = useCallback((id: string, text: string) => {
    setTodos(ts => ts.map(t => t.id === id ? { ...t, comments: [{ who: user?.name || '我', time: '刚刚', text }, ...t.comments] } : t));
    void call(`${base}/todos/${encodeURIComponent(id)}/comments`, 'POST', { text });
  }, [base, call, user?.name]);
  const reopenTodo = useCallback((id: string) => {
    if (lockedTodo(id)) return;
    setTodos(ts => ts.map(t => t.id === id ? { ...t, status: '进行中', result: undefined, comments: [{ who: '系统', time: '刚刚', text: `由 ${user?.name || '我'} 重新打开`, system: true }, ...t.comments] } : t));
    void call(`${base}/todos/${encodeURIComponent(id)}/reopen`, 'POST', {});
    notify('待办已重新打开');
  }, [base, call, lockedTodo, notify, user?.name]);

  const transitionNode = useCallback(async (operation: NodeTransition) => {
    const { action, fromNode, reason } = operation;
    if (fromNode !== node || nodeRequests.current.has(bidId)) return false;
    const target = action === 'advance' ? fromNode + 1 : operation.toNode;
    if (target > 9 || (action === 'rollback' && (target >= fromNode || !reason.trim()))) return false;
    const applyNode = (currentNode: number) => {
      const display = Math.max(1, currentNode);
      setBids(rows => rows.map(row => row.id === bidId ? { ...row, node: display } : row));
      if (activeBidId.current === bidId) {
        nodeReadGeneration.current += 1;
        setNode(display);
        setLive(bundle => bundle && { ...bundle, node: display });
      }
    };
    if (!online) {
      if (bidId) {
        throw new Error('投标服务未连接，无法保存节点');
      }
      setNode(target);
      notify(`${action === 'advance' ? '已推进到' : '已回退到'}「${D.NODES[target]}」`);
      return true;
    }
    nodeRequests.current.add(bidId);
    try {
      const result = await api(`${base}/node`, { method: 'POST', body: operation });
      applyNode(result.currentNode);
      if (activeBidId.current !== bidId) return false;
      notify(action === 'advance'
        ? `已推进到「${D.NODES[result.currentNode]}」${reason?.trim() ? '，推进说明已写入节点日志' : ''}`
        : `已回退到「${D.NODES[result.currentNode]}」，回退原因已写入节点日志；之后节点转为待开始`);
      return true;
    } catch (error) {
      // 冲突或响应丢失后核对服务端节点，保留说明供用户检查。
      const detail = await api(base).catch(() => null);
      if (typeof detail?.node?.current === 'number') applyNode(detail.node.current);
      throw error;
    } finally {
      nodeRequests.current.delete(bidId);
    }
  }, [api, base, bidId, node, notify, online]);
  const advanceNode = useCallback((fromNode: number, reason: string) =>
    transitionNode({ action: 'advance', fromNode, reason }), [transitionNode]);
  const rollbackNode = useCallback((fromNode: number, toNode: number, reason: string) =>
    transitionNode({ action: 'rollback', fromNode, toNode, reason }), [transitionNode]);
  const deleteComment = useCallback((todoId: string, index: number) => {
    setTodos(ts => ts.map(t => t.id === todoId ? { ...t, comments: t.comments.filter((_, i) => i !== index) } : t));
    notify('评论已删除');
  }, [notify]);
  const [clarComments, setClarComments] = useState<Record<string, D.Comment[]>>(D.CLAR_COMMENTS);
  const [clarId, setClarIdRaw] = useState<string | null>(null);
  const commentClar = useCallback((id: string, text: string) => {
    setClarComments(m => ({ ...m, [id]: [{ who: user?.name || '我', time: '刚刚', text }, ...(m[id] || [])] }));
  }, [user?.name]);
  const answerClar = useCallback((id: string, answer: string | null) => {
    setClars(cs => cs.map(c => c.id === id ? { ...c, status: answer === null ? '待答复' : '已答复', answer: answer ?? undefined } : c));
    void call(`${base}/clarifications/${encodeURIComponent(id)}/status`, 'POST', answer === null ? { status: 'open' } : { status: 'answered', answer });
    notify(answer === null ? '澄清已重新打开' : '答复已提交，已同步到澄清条目');
  }, [base, call, notify]);
  const deleteClarComment = useCallback((id: string, index: number) => {
    setClarComments(m => ({ ...m, [id]: (m[id] || []).filter((_, i) => i !== index) }));
    notify('评论已删除');
  }, [notify]);
  // ---- 投标轮次：不固定个数。先改本地（界面立即响应），再调后端；后端未支持时提示只在页面生效 ----
  const curRound = rounds.find(r => r.state === 'now') || rounds[rounds.length - 1] || D.ROUNDS[0];
  const roundName = useCallback((code: string) => rounds.find(r => r.no === code)?.label || D.defaultRoundName(Number(code.slice(1)) || 1), [rounds]);
  const localOnly = useCallback(() => notify('后端轮次接口尚未上线，本次只在页面上生效，刷新后恢复'), [notify]);
  const advanceRound = useCallback(async (form: RoundAdvance) => {
    const prev = curRound, nextNo = Math.max(...rounds.map(r => r.roundNo)) + 1;
    const name = form.name.trim() || D.defaultRoundName(nextNo);
    setRounds(rs => [...rs.map(r => r.state === 'now' ? { ...r, state: 'done' as const, locked: form.lockPrevious, note: form.lockPrevious ? '已结束 · 待办已锁定' : '已结束' } : r),
      { no: 'R' + nextNo, roundNo: nextNo, label: name, state: 'now', date: (today || '').slice(5), due: form.dueAt || undefined, final: form.final, note: '进行中' }]);
    const r = await call(`${base}/rounds`, 'POST', { ...form, name });
    if (!r) { localOnly(); return; }
    notify(`已进入 R${nextNo} · ${name}${form.lockPrevious ? `，${prev.no} 的任务和待办已锁定` : ''}${form.carryDeliveryTaskIds.length ? `，已复制 ${form.carryDeliveryTaskIds.length} 项交付物到本轮` : ''}`);
    setBundleGen(n => n + 1);
  }, [base, call, curRound, localOnly, notify, rounds, today]);
  const rollbackRound = useCallback(async (toRoundNo: number, reason: string) => {
    const target = rounds.find(r => r.roundNo === toRoundNo);
    if (!target) return;
    setRounds(rs => rs.map(r => r.roundNo === toRoundNo ? { ...r, state: 'now', locked: false, note: '进行中' } : r.roundNo > toRoundNo && r.state !== 'cancelled' ? { ...r, state: 'cancelled', note: '已撤销（回退）' } : r));
    setTodos(ts => ts.map(t => (t.roundNo || 1) > toRoundNo && !['已完成', '已归档', '已取消'].includes(t.status) ? { ...t, status: '已取消', comments: [{ who: '系统', time: '刚刚', text: `轮次回退到 ${target.no} · ${target.label}，本待办已取消。原因：${reason}`, system: true }, ...t.comments] } : t));
    const r = await call(`${base}/rounds/rollback`, 'POST', { toRoundNo, reason });
    if (!r) { localOnly(); return; }
    notify(`已回退到 ${target.no} · ${target.label}，之后轮次的任务和待办已取消，交付物和标书已保留`);
    setBundleGen(n => n + 1);
  }, [base, call, localOnly, notify, rounds]);
  const updateRound = useCallback(async (roundNo: number, patch: { name?: string; dueAt?: string; final?: boolean; locked?: boolean }) => {
    setRounds(rs => rs.map(r => r.roundNo !== roundNo ? r : { ...r, label: patch.name ?? r.label, due: patch.dueAt ?? r.due, final: patch.final ?? r.final, locked: patch.locked ?? r.locked,
      note: r.state === 'done' ? ((patch.locked ?? r.locked) ? '已结束 · 待办已锁定' : '已结束') : r.note }));
    const r = await call(`${base}/rounds/${roundNo}`, 'PATCH', patch);
    if (!r) { localOnly(); return; }
    notify('轮次已更新');
  }, [base, call, localOnly, notify]);
  const setAtbField = useCallback((group: string, field: string, value: string) => {
    setAtb(gs => gs.map(g => g.key !== group ? g : { ...g, fields: g.fields.map(([k, v]) => [k, k === field ? value : v] as [string, string]) }));
  }, []);
  const createBid = useCallback(async (form: { country: string; form: string; target: string; tenderSide:'AC'|'DC' }) => {
    // 后端只存商机 / 团队；国家、招标形式、招标对象进入 ATB 基本信息，由详情页继续补录
    const r = await call('/bids', 'POST', { opportunityId: 'OP-CATL-001', sppTeam: '储能 SPP', tenderSide:form.tenderSide });
    if (!r?.id) return;
    const {id,number}=r;
    setBids(bs => bs.some(b => b.number === number) ? bs : [{ id, number, customer: '宁德时代', project: '储能项目', round: 'R1', roundName: '首轮', node: 1, owner: '李明', team: '储能 SPP', due: '2026-11-20', left: '27 天', from: user?.name || '李明', fromDate: (today || '2026-10-24'), status: '进行中', mine: true }, ...bs]);
    setModal({ kind: 'created', number });
  }, [call, today, user?.name]);

  const value = useMemo<P9State>(() => ({
    api, user, online, today, listState, listError, reloadList, view, setView, tab, setTab, roomTaskOrigin, personalFilter, setPersonalFilter, archiveTarget, openArchiveFolder, bids, bid, openBid, live, node, syncNode: setNode, advanceNode, rollbackNode, rounds, curRound, roundName, advanceRound, rollbackRound, updateRound, deleteComment, clarComments, commentClar, deleteClarComment, clarId, setClarId: setClarIdRaw, answerClar,
    atb, setAtbField, todos, completeTodo, commentTodo, reopenTodo, clars, plan, setPlan, docsState, setDocsState,
    meetingId, setMeetingId, todoId, setTodoId, modal, setModal, createBid, toast, notify, call, exit: onExit, dockOpen, setDockOpen,
  }), [api, user, online, today, listState, listError, reloadList, view, tab, setTab, personalFilter, setPersonalFilter, archiveTarget, openArchiveFolder, bids, bid, openBid, live, node, advanceNode, rollbackNode, rounds, curRound, roundName, advanceRound, rollbackRound, updateRound, deleteComment, clarComments, commentClar, deleteClarComment, clarId, answerClar, atb, setAtbField, todos, completeTodo, commentTodo, reopenTodo, clars, plan, docsState, meetingId, todoId, modal, createBid, toast, notify, call, onExit, dockOpen]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
