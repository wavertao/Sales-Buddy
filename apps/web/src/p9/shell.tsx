// P9 布局外壳：详情页顶栏 / 节点条 / Tab 行、右侧常驻投标助理。
import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft, ArrowUp, AtSign, Bot, Check, ChevronRight, ChevronsRight, Clock3,
  MessageSquare, Mic, Plus, Sparkles, SquarePen, Users,
} from 'lucide-react';
import * as D from './demo';
import { TABS, useP9 } from './store';
import { cx } from './ui';

/** 详情页顶栏 + 节点条 + 11 个 Tab。 */
export function DetailHeader({ right }: { right?: React.ReactNode }) {
  const { bid, node, setView, tab, setTab, setModal, notify, live, call, dockOpen, setDockOpen, curRound: round } = useP9();
  const daysLeft = live?.daysLeft ?? 12;
  const curRound = `${round.no} · ${round.label}`;
  return (
    <>
      <div className="p9-topbar">
        <div className="p9-topbar-left">
          <button type="button" className="p9-back" onClick={() => setView('list')} aria-label="返回投标列表"><ArrowLeft size={14} /></button>
          <span className="p9-bid-no">{bid.number} · {curRound}</span>
          <span className="p9-slash">/</span>
          <b className="p9-bid-name">{bid.customer} · {bid.project}</b>
          <span className="p9-status-pill"><i />进行中 · 节点 {D.NODE_NO[node]} {D.NODES[node]}</span>
        </div>
        <div className="p9-topbar-right">
          {!bid.deliveryOnly && (right ?? <>
            <span className="p9-time-pill"><Clock3 size={11} />{daysLeft >= 0 ? `距开标 ${daysLeft} 天` : `已过开标 ${-daysLeft} 天`}</span>
            <button type="button" className={cx('p9-ai-btn', dockOpen && 'is-on')} onClick={() => setDockOpen(!dockOpen)} aria-pressed={dockOpen}><Sparkles size={13} />和纵横对话</button>
            <button type="button" className="p9-group-btn" onClick={async () => { const r = await call(`/bids/${encodeURIComponent(bid.id)}/group`, 'POST', {}); notify(r?.url ? '已建群：' + r.url : '已发起建群：SPP 团队 6 人已拉入钉钉群'); }}><Users size={13} />一键建群</button>
          </>)}
        </div>
      </div>
      {!bid.deliveryOnly && <div className="p9-nodebar">
        {D.NODES.map((n, i) => {
          if (i === 0) return null;
          const state = i < node ? 'done' : i === node ? 'now' : 'todo';
          const date = state === 'now' ? '当前节点' : state === 'done' ? '已通过' : '待开始';
          return (
            <button type="button" key={n} className={cx('p9-node', 'is-' + state)} disabled={state === 'todo'}
              onClick={() => setModal(i === node ? { kind: 'advance' } : { kind: 'rollback', to: i })}
              title={i === node ? '点击推进到下一节点' : state === 'done' ? `回退到「${n}」` : n}>
              <span className="p9-node-top"><span className="p9-node-dot">{state === 'done' ? <Check size={9} strokeWidth={3} /> : state === 'now' ? <i /> : null}</span>{i < 9 && <span className="p9-node-line" />}</span>
              <span className="p9-node-name">{n}</span>
              <span className="p9-node-date">{date}</span>

            </button>
          );
        })}
      </div>}
      <nav className="p9-tabs" role="tablist">
        {TABS.filter(([id]) => !bid.deliveryOnly || id === 'todos').map(([id, label, dot]) => (
          <button type="button" role="tab" aria-selected={tab === id} key={id} className={cx('p9-tab', tab === id && 'is-on')} onClick={() => setTab(id)}>
            {label}{dot && <i className="p9-tab-dot" />}
          </button>
        ))}
      </nav>
    </>
  );
}

const REPLIES: [RegExp, string][] = [
  [/风险|有救/, '真正的风险只有两处：技术标 12 项强制响应、报价未过 BSD。今天若闭环，按时交标没问题。'],
  [/待办/, '我的待办 5 项，其中 2 条逾期、1 条今日到期：先闭环「补齐 3 个基本信息字段」与「指派 2 条拆解条目的责任人」。'],
  [/进度|到哪/, '当前节点 ③ 标书分解，距交标 12 天，健康度 68（安全线 80），有 2 条逾期任务。'],
  [/催/, '已催办：报价过会已发给李明与 BSD，18:00 前未回将升级 L3，并同步到部门主管的日报。'],
  [/响应清单|技术标/, '技术标 12 项强制响应：已完成 8 项，陈磊名下还有 4 项待回填参数（4.3 消防认证、UL9540A、并网测试、可用率测算）。'],
];

/** 右侧常驻投标助理。variant="cockpit" 为驾驶舱的渐变头像 + 会话版；其余屏为上下文条 + 快捷问。 */
export function Dock({ variant = 'default', context, initial }: { variant?: 'default' | 'cockpit'; context?: { badges: string[]; note: string }; initial?: D.ChatMsg[] }) {
  const { bid, call, live, dockOpen, setDockOpen } = useP9();
  const [msgs, setMsgs] = useState<D.ChatMsg[]>(initial ?? [D.DOCK_WELCOME]);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [msgs]);
  const send = async (text: string) => {
    const t = text.trim();
    if (!t || busy) return;
    const now = new Date().toTimeString().slice(0, 5);
    setMsgs(m => [...m, { who: 'me', text: t, meta: now }]);
    setQ(''); setBusy(true);
    const r = await call(`/bids/${encodeURIComponent(bid.id)}/assistant/chat`, 'POST', { question: t });
    const canned = REPLIES.find(([re]) => re.test(t))?.[1] ?? `已引用本标数据回答：健康度 ${live?.health?.score ?? 68}。你可以在作战室核对逾期任务及负责人。结论仅供内部参考。`;
    setMsgs(m => [...m, { who: 'ai', text: r?.reply || r?.answer || canned, meta: now + ' · 已引用本标数据' }]);
    setBusy(false);
  };
  // 收起态不占位，点顶栏「和纵横对话」展开
  if (!dockOpen) return null;
  const ctx = context ?? { badges: [`${bid.number} · R2`, '节点 ③ 标书分解', `健康度 ${live?.health?.score ?? 68}`], note: '已接入：健康度 / 卡点 / 逾期任务 / 澄清 · 实时' };
  return (
    <aside className={cx('p9-dock', 'is-' + variant)}>
      <header className="p9-dock-head">
        <span className={cx('p9-dock-av', variant === 'cockpit' && 'is-grad')}>{variant === 'cockpit' ? <Sparkles size={14} /> : <Bot size={14} />}</span>
        <div className="p9-grow"><b>投标助理</b><small>AI · 已接入本标 21 项数据</small></div>
        <button type="button" className={cx('p9-dock-btn', variant === 'cockpit' && 'tone-blue')} title="新对话" onClick={() => setMsgs([D.DOCK_WELCOME])}><SquarePen size={13} /></button>
        <button type="button" className="p9-dock-btn" title="收起" aria-label="收起投标助理" onClick={() => setDockOpen(false)}><ChevronsRight size={13} /></button>
      </header>
      {variant === 'default' && <>
        <div className="p9-dock-ctx">
          <div className="p9-dock-badges">{ctx.badges.map((b, i) => <span key={b} className={cx(i === 0 && 'is-main')}>{b}</span>)}</div>
          <small>{ctx.note}</small>
        </div>
        <div className="p9-dock-quick">{D.DOCK_QUICK.map(x => <button type="button" key={x} onClick={() => void send(x)}>{x}</button>)}</div>
      </>}
      <div className="p9-dock-chat">
        {variant === 'cockpit' && <div className="p9-dock-date"><span>今天 · 10-24 · 本标会话</span></div>}
        {msgs.map((m, i) => m.who === 'me'
          ? <div key={i} className="p9-msg-me"><p>{m.text}</p><small>{m.meta}</small></div>
          : <div key={i} className="p9-msg-ai"><span className="p9-msg-tag"><Bot size={11} />投标助理</span><p>{m.text}</p>
            {m.chips && <div className="p9-msg-chips">{m.chips.map(c => <button type="button" key={c} onClick={() => void send(c)}>{c}</button>)}</div>}
            <small>{m.meta}</small></div>)}
        {busy && <div className="p9-msg-ai is-busy"><span className="p9-msg-tag"><Bot size={11} />投标助理</span><p>正在查本标数据…</p></div>}
        <div ref={end} />
      </div>
      <div className="p9-dock-input">
        <div className="p9-dock-box">
          <textarea value={q} rows={2} onChange={e => setQ(e.target.value)} placeholder="问问这个标的事，或说一句「催一下报价过会」…" onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(q); } }} />
          <div className="p9-dock-ctrl">
            <Plus size={14} />{variant === 'cockpit' ? <AtSign size={14} /> : <Mic size={14} />}<span className="p9-grow" />
            {variant === 'cockpit' && <Mic size={14} />}
            <button type="button" className="p9-send" onClick={() => void send(q)} aria-label="发送"><ArrowUp size={13} /></button>
          </div>
        </div>
        <small>AI 会引用本标数据回答 · 结论仅供内部参考</small>
      </div>
    </aside>
  );
}
