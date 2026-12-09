import React,{useEffect,useRef,useState} from 'react';
import {Archive,CircleCheck,CircleX,Compass,LayoutGrid,ListTodo,LogOut,MessageCircle,PenLine,Plus,Settings} from 'lucide-react';
import type {Any} from './types';
import {listTime,useQuery} from './shared';
import {CueAvatar} from './blocks';
import type {Ctx} from './context';
import {adminLinks,type WorkspaceSidebarActions} from './WorkspaceSidebar';

/**
 * 移动端侧边栏（屏 C13.4 / C13.4a / C13.4b），数值逐项取自
 * `原型/CRM智能助手 V ft1026 v2.pen`（2026-12-08 版）：
 *
 * C13.4 侧边栏展开（TE9DJ）
 *   遮罩 p2TnQ9：全屏 #00000066
 *   侧边栏 R2ijMT：318 宽、$crm-card、r[0,24,24,0]、阴影 8/0/24 #00000029、padding[24,0,16,0]、纵向
 *   品牌 pvrHc：40 高 pad[0,16] gap8 → 组合图标 35 + 文字列(纵横 15/700 #1A2F9E、SALESBUDDY 7/ls.6 #5B6577)
 *     + spacer + 新建 36 圆 $crm-primary-light / square-pen 18
 *   选项卡 R3oYk pad[18,16,6,16] 11 灰；功能行 46 高 pad[0,16] → 行内容 40 高 r12 pad[0,10] gap12，图标 20 / 文字 15
 *   分隔线 IATDg 1px $crm-border；近期对话 gcnNq pad[10,16,4,16] 11 灰
 *   会话列表 fejet gap2 pad[0,16]；会话行 38 高 r10 pad[0,10]，标题 14/常规，选中 $crm-bg
 *   底栏 P2V4vE 52 高 gap8 pad[0,16]：设置 40(22) + 搜索框 fill×38 r999 1px $crm-border 占位 15 + 退出 40(22)
 *
 * C13.4a 会话长按（Y12J1C）：不再有全层遮罩2；会话操作面板 fIBeh 是绝对定位的**浮动小菜单**
 *   x112、宽 194、r16、pad6、阴影 0/10/28 #0000002E；两项 46 高 pad[0,10] gap10（图标 18 / 文字 13.5），中间 1px 分割线（左右让 10）
 *
 * C13.4b 左滑删除（Zsq0J）：会话行改为 38 高 clip 的定位容器（layout none）
 *   行卡 Pu0cc：286 宽 × 38，$crm-bg，r10，pad[0,10]，左滑位移 −92（实现里加大到 −94，让行卡与按钮之间留 10 间距）
 *   左滑 · 重命名 bqcyS：x194，38×38 圆，$crm-primary，白色 pen-line 18
 *   左滑 · 归档 LJrCW：x240，38×38 圆，#8E8EA0，白色 archive 18
 */

const DRAWER_TABS = [
  {id: 'chats', label: '对话', icon: MessageCircle},
  {id: 'home', label: '小Cue'},
  {id: 'crm', label: '客户经营', icon: Compass},
  {id: 'goals', label: '待办', icon: ListTodo},
  {id: 'toolbox', label: '工具箱', icon: LayoutGrid},
];

/** 左滑位移：两颗 38 圆钮 + 钮间距 8 + 行卡与钮间距 10 = 94（与 redesign.css 里 .is-open 的位移保持一致） */
const SWIPE_OFFSET = 94;
/** 松手时位移过半（46px）即吸附展开，否则收回 */
const SWIPE_SNAP = SWIPE_OFFSET / 2;
/** 甩动速度阈值（px/ms）：快速轻扫即使没过半也按方向展开/收回 */
const SWIPE_FLING = 0.35;
const LONG_PRESS_MS = 480;
/** 松手后的吸附动画：展开带一点回弹，收回用无回弹的减速曲线 */
const EASE_OPEN = 'cubic-bezier(.25,1.3,.5,1)';
const EASE_CLOSE = 'cubic-bezier(.22,1,.36,1)';

type RowState = {open?: boolean; sheet?: boolean};
type Press = {
  x: number; y: number; timer: number | null;
  /** 按下时行卡的基准位置（0 或 −SWIPE_OFFSET） */
  base: number;
  /** 当前行卡位移（含橡皮筋阻尼） */
  pos: number;
  dragging: boolean; longFired: boolean;
  /** 最近 ~100ms 的位移采样，用于算松手速度 */
  samples: {t: number; x: number}[];
  raf: number | null;
  slide: HTMLElement | null;
};

/** 超出范围时的橡皮筋阻尼：越拉越重，最多再多出 ~24px */
function rubber(over: number) { return 24 * (1 - Math.exp(-over / 60)); }
function clamp01(n: number) { return n < 0 ? 0 : n > 1 ? 1 : n; }

/** 把位移直接写到 DOM（跟手阶段不走 React），圆钮按露出程度渐显+缩放 */
function paintSwipe(slide: HTMLElement, x: number, animate: boolean, opening?: boolean) {
  const card = slide.querySelector<HTMLElement>('.card');
  const archiveBtn = slide.querySelector<HTMLElement>('.swipe.archive');
  const renameBtn = slide.querySelector<HTMLElement>('.swipe.rename');
  const t = animate ? 'transform .42s ' + (opening ? EASE_OPEN : EASE_CLOSE) + ', opacity .25s ease' : 'none';
  const reveal = -x;
  if (card) { card.style.transition = animate ? 'transform .42s ' + (opening ? EASE_OPEN : EASE_CLOSE) + ', background-color .15s ease' : 'none'; card.style.transform = 'translate3d(' + x + 'px,0,0)'; }
  /* 归档在最右，先露出；重命名稍后跟上，形成错落感 */
  const pa = clamp01(reveal / 48), pr = clamp01((reveal - 34) / 50);
  for (const [btn, pp] of [[archiveBtn, pa], [renameBtn, pr]] as const) {
    if (!btn) continue;
    btn.style.transition = t;
    btn.style.opacity = String(pp);
    btn.style.transform = 'scale(' + (0.6 + 0.4 * pp) + ')';
  }
}
function clearSwipe(slide: HTMLElement) {
  slide.querySelectorAll<HTMLElement>('.card, .swipe').forEach(el => { el.style.transition = ''; el.style.transform = ''; el.style.opacity = ''; });
}

export function MobileDrawer({ctx, sidebar}: {ctx: Ctx; sidebar: WorkspaceSidebarActions}) {
  const convs = useQuery(() => ctx.api('/conversations'), []);
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<Record<string, RowState>>({});
  const [showAdmin, setShowAdmin] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const press = useRef<Press | null>(null);
  const suppressClick = useRef(false);
  const swipeMoved = useRef(false);

  const convList: Any[] = convs.data || [];
  const visible = convList.filter((c: Any) => !q || titleOf(c).toLowerCase().includes(q.toLowerCase()));
  const sheetId = Object.keys(rows).find(id => rows[id].sheet);
  const sheetConv = convList.find((c: Any) => c.id === sheetId);
  const openId = Object.keys(rows).find(id => rows[id].open);
  /* 长按过程中正被按住的行（按压反馈），以及正在播放退出动画的小菜单 */
  const [pressingId, setPressingId] = useState<string | null>(null);
  /* 最近一次点击的会话：只做一道极淡的瞬态底色，表示“点到了”，不代表当前打开 */
  const [touchedId, setTouchedId] = useState<string | null>(null);
  const touchedTimer = useRef<number | null>(null);
  const [leavingSheetId, setLeavingSheetId] = useState<string | null>(null);
  /* C13.4c 重命名弹窗（BahWa）：{ conversation, value } */
  const [renaming, setRenaming] = useState<Any>(null);
  const renameInput = useRef<HTMLInputElement>(null);
  /* C13.4d 归档提示（lnpMU）：{ conversation, archivedAt }，6 秒后自动消失 */
  const [archivedNote, setArchivedNote] = useState<Any>(null);
  const archivedTimer = useRef<number | null>(null);
  const lastSheetId = useRef<string | undefined>(undefined);
  useEffect(() => {
    const prev = lastSheetId.current;
    lastSheetId.current = sheetId;
    if (!prev || prev === sheetId) return;
    setLeavingSheetId(prev);
    const timer = window.setTimeout(() => setLeavingSheetId(id => (id === prev ? null : id)), 170);
    return () => window.clearTimeout(timer);
  }, [sheetId]);
  const activeTab = ctx.page === 'chat' ? 'chats' : ['calendar', 'todos'].includes(ctx.page) ? 'home' : ctx.page;

  /* 点击面板空白处收起浮动小菜单 / 左滑行；点菜单本身不收起。用 pointerdown，触屏上手指一按下就开始收回 */
  useEffect(() => {
    const closeAll = (event: PointerEvent) => {
      const target = event.target as HTMLElement;
      if (listRef.current?.contains(target) || target.closest?.('.sb-drawer .sheet')) return;
      setRows(current => Object.keys(current).length ? {} : current);
    };
    document.addEventListener('pointerdown', closeAll);
    return () => document.removeEventListener('pointerdown', closeAll);
  }, []);

  /* 行的开合状态变化后，把松手时留下的内联样式交还给 CSS（等吸附动画走完） */
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const timer = window.setTimeout(() => {
      list.querySelectorAll<HTMLElement>('.slide').forEach(slide => { if (press.current?.slide !== slide) clearSwipe(slide); });
    }, 460);
    return () => window.clearTimeout(timer);
  }, [rows]);

  function setRow(id: string, next: RowState) {
    setRows(current => {
      const result: Record<string, RowState> = {};
      for (const key of Object.keys(current)) result[key] = key === id ? {...current[key], ...next} : {open: false};
      if (!(id in current)) result[id] = next;
      return result;
    });
  }
  function openSheet(id: string) { setRows({[id]: {sheet: true}}); }
  function closeSheet() { setRows({}); }

  /** 点击会话时给一道 420ms 的浅灰反馈；真正的选中态只跟随“当前打开的会话”。 */
  function markTouched(id: string) {
    if (touchedTimer.current) window.clearTimeout(touchedTimer.current);
    setTouchedId(id);
    touchedTimer.current = window.setTimeout(() => setTouchedId(null), 420);
  }

  function openConversation(c: Any) {
    if (suppressClick.current) { suppressClick.current = false; return; }
    sidebar.onOpenChat(c);
  }

  /** C13.4a 浮动小菜单（Y12J1C）：宽 194、r16、pad6；两项 46 高（图标 18 / 文字 13.5），中间 1px 分割线左右让 10 */
  function sheetMenu(c: Any, leaving = false) {
    return <div className={'sheet' + (leaving ? ' leaving' : '')} role="menu" aria-hidden={leaving || undefined} aria-label="会话操作" data-testid={leaving ? undefined : 'sb-session-sheet'}>
      <button type="button" role="menuitem" className="item" onClick={() => rename(c)}><PenLine size={18}/><span>重命名</span></button>
      <div className="rule"><i/></div>
      <button type="button" role="menuitem" className="item" onClick={() => void archive(c)}><Archive size={18}/><span>归档</span></button>
    </div>;
  }

  /** 打开重命名弹窗（pen BahWa）：输入框预填当前标题，Enter 保存，Esc 取消 */
  function rename(c: Any) {
    closeSheet();
    setRenaming({conversation: c, value: titleOf(c)});
    window.setTimeout(() => { renameInput.current?.focus(); renameInput.current?.select(); }, 30);
  }
  async function submitRename() {
    const current = renaming;
    if (!current) return;
    const next = String(current.value || '').trim();
    setRenaming(null);
    if (!next || next === titleOf(current.conversation)) return;
    try {
      await ctx.api('/conversations/' + encodeURIComponent(current.conversation.id) + '/title', {method: 'PATCH', body: {title: next}});
      convs.reload();
    } catch (error: Any) {
      ctx.toast(error.message || '重命名失败，请重试');
    }
  }

  /** 归档（pen XwLgf）：行从列表移除，底部居中弹 44 高提示条，点「撤销」恢复 */
  async function archive(c: Any) {
    closeSheet();
    setRows({});
    try {
      const updated = await ctx.api('/conversations/' + encodeURIComponent(c.id) + '/archive', {method: 'PATCH', body: {archived: true}});
      convs.setData((items: Any[]) => (items || []).filter(item => item.id !== c.id));
      convs.reload();
      sidebar.onArchiveChange?.({...c, archivedAt: updated?.archivedAt});
      setArchivedNote({conversation: c, archivedAt: updated?.archivedAt});
      if (archivedTimer.current) window.clearTimeout(archivedTimer.current);
      archivedTimer.current = window.setTimeout(() => setArchivedNote(null), 6000);
    } catch (error: Any) {
      ctx.toast(error.message || '归档失败，请重试');
    }
  }
  async function undoArchive() {
    const note = archivedNote;
    if (!note) return;
    setArchivedNote(null);
    if (archivedTimer.current) window.clearTimeout(archivedTimer.current);
    /* 刚从列表里就近插回去，位置不动 */
    convs.setData((items: Any[]) => [{...note.conversation, archivedAt: null}, ...(items || [])]);
    try {
      await ctx.api('/conversations/' + encodeURIComponent(note.conversation.id) + '/archive', {method: 'PATCH', body: {archived: false}});
      convs.reload();
    } catch (error: Any) {
      ctx.toast(error.message || '撤销失败，请重试');
      convs.reload();
    }
  }

  /* ---------- 手势：长按弹小菜单（C13.4a）；左滑露出 94px（C13.4b） ----------
   * 跟手阶段直接改 DOM（rAF 合帧、无 transition），松手后按「位移过半 或 甩动速度」决定吸附方向，
   * 用带回弹的曲线从当前位置平滑过渡到终点。同一时间只有一行展开；滚动列表、点别处、点其它行都会收回。 */
  function pressDown(id: string, event: React.PointerEvent) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    /* 触屏上滑动后浏览器常常不再派发 click，上一次留下的屏蔽标记在新一次按下时清掉，避免吞掉下一次点击 */
    suppressClick.current = false;
    /* 别的行开着时，第一下点击只负责收回它，不触发打开会话 */
    if (openId && openId !== id) {
      setRows({});
      suppressClick.current = true;
      return;
    }
    const rowOpen = !!rows[id]?.open;
    const slide = (event.currentTarget as HTMLElement).closest<HTMLElement>('.slide');
    /* 吸附动画还没走完就再次按住：从行卡当前实际位置接着跟手，不跳回端点 */
    const card = slide?.querySelector<HTMLElement>('.card');
    const live = card ? new DOMMatrixReadOnly(getComputedStyle(card).transform === 'none' ? undefined : getComputedStyle(card).transform).m41 : NaN;
    const base = Number.isFinite(live) ? Math.max(-SWIPE_OFFSET, Math.min(0, live)) : rowOpen ? -SWIPE_OFFSET : 0;
    press.current = {x: event.clientX, y: event.clientY, timer: null, base, pos: base, dragging: false, longFired: false, samples: [{t: event.timeStamp, x: event.clientX}], raf: null, slide};
    swipeMoved.current = false;
    if (!rowOpen) setPressingId(id);
    press.current.timer = window.setTimeout(() => {
      const p = press.current;
      if (!p || p.dragging || rowOpen) return;
      p.longFired = true;
      setPressingId(null);
      /* 安卓上给一下轻微震动反馈；iOS Safari 不支持，忽略即可 */
      try { navigator.vibrate?.(8); } catch { /* ignore */ }
      openSheet(id);
    }, LONG_PRESS_MS);
  }
  function pressMove(id: string, event: React.PointerEvent) {
    const p = press.current;
    if (!p) return;
    const dx = event.clientX - p.x, dy = event.clientY - p.y;
    if (!p.dragging) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { if (p.timer) window.clearTimeout(p.timer); press.current = null; setPressingId(null); return; }
      if (Math.abs(dx) > 6 && Math.abs(dx) > Math.abs(dy)) {
        p.dragging = true;
        setPressingId(null);
        if (p.timer) window.clearTimeout(p.timer);
        /* 捕获指针：手指滑出行外也继续跟手 */
        try { (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId); } catch { /* ignore */ }
        /* 开始拖另一行时，先把已展开的行收回 */
        if (openId && openId !== id) setRows({});
        /* 从起滑点重新计算，避免 6px 死区造成的“跳一下” */
        p.x = event.clientX;
      }
    }
    if (!p.dragging) return;
    swipeMoved.current = true;
    const raw = p.base + (event.clientX - p.x);
    p.pos = raw > 0 ? rubber(raw) : raw < -SWIPE_OFFSET ? -SWIPE_OFFSET - rubber(-SWIPE_OFFSET - raw) : raw;
    p.samples.push({t: event.timeStamp, x: event.clientX});
    while (p.samples.length > 2 && event.timeStamp - p.samples[0].t > 100) p.samples.shift();
    if (p.raf == null) {
      p.raf = requestAnimationFrame(() => {
        const cur = press.current;
        if (!cur || !cur.slide) return;
        cur.raf = null;
        paintSwipe(cur.slide, cur.pos, false);
      });
    }
  }
  function pressUp(id: string, cancelled = false) {
    const p = press.current;
    press.current = null;
    setPressingId(null);
    if (!p) return;
    if (p.timer) window.clearTimeout(p.timer);
    if (p.raf != null) cancelAnimationFrame(p.raf);
    if (p.dragging) {
      suppressClick.current = true;
      const first = p.samples[0], last = p.samples[p.samples.length - 1];
      const dt = last.t - first.t;
      const v = dt > 0 ? (last.x - first.x) / dt : 0;
      let open: boolean;
      if (cancelled) open = p.base < 0;
      else if (v <= -SWIPE_FLING) open = true;
      else if (v >= SWIPE_FLING) open = false;
      else open = p.pos <= -SWIPE_SNAP;
      if (p.slide) paintSwipe(p.slide, open ? -SWIPE_OFFSET : 0, true, open);
      setRow(id, {open, sheet: false});
      return;
    }
    if (p.longFired) { suppressClick.current = true; return; }
    markTouched(id);
    if (rows[id]?.open) {
      if (p.slide) paintSwipe(p.slide, 0, true, false);
      setRow(id, {open: false});
      suppressClick.current = true;
    }
  }

  return <>
    <div className="sb-overlay" onClick={() => ctx.setPage(ctx.page)}/>
    <aside className="sb-drawer" aria-label="侧边栏" data-testid="sb-drawer">
      <div className="brand">
        <span className="sb-drawer-logo">
          <img src="/sales-buddy-mark.svg" alt="" width={35} height={35}/>
          <span className="word"><b>纵横</b><small>SALESBUDDY</small></span>
        </span>
        <span className="spacer"/>
        <button type="button" className="new" aria-label="新建会话" onClick={() => sidebar.onNewChat()}><Plus size={18}/></button>
      </div>

      <div className="label">选项卡</div>
      <nav className="sb-drawer-tabs" aria-label="选项卡">
        {DRAWER_TABS.map(item => {
          const on = activeTab === item.id;
          return <div key={item.id} className="slot">
            <button type="button" className={'row' + (on ? ' on' : '')} aria-label={item.label} aria-current={on ? 'page' : undefined} onClick={() => ctx.setPage(item.id)}>
              {item.id === 'home' ? <CueAvatar size={20}/> : item.icon && <item.icon size={20}/>}
              <span>{item.label}</span>
            </button>
          </div>;
        })}
        {ctx.user.role === 'admin' && <>
          <div className="slot">
            <button type="button" className="row" aria-expanded={showAdmin} onClick={() => setShowAdmin(!showAdmin)}><Settings size={20}/><span>管理员</span></button>
          </div>
          {showAdmin && <div className="admin" role="group" aria-label="管理菜单">{adminLinks.map(link => <button key={link.id} type="button" className="sub" onClick={() => sidebar.onNavigate(link.id)}><link.icon size={14}/>{link.label}</button>)}</div>}
        </>}
      </nav>

      <div className="sep"/>
      <div className="label recent">近期对话</div>

      <div className="sessions" ref={listRef} onScroll={() => { if (openId && !press.current) setRows({}); }}>
        {visible.map((c: Any) => {
          const state = rows[c.id] || {};
          const title = titleOf(c);
          return <div key={c.id} className={'slide' + (state.open ? ' is-open' : '') + (pressingId === c.id ? ' is-pressing' : '') + (state.sheet ? ' has-sheet' : '') + (touchedId === c.id ? ' is-touched' : '')} data-row={c.id} data-open={state.open ? 'true' : 'false'} data-testid="sb-session-row">
            <button type="button" className="swipe rename" aria-label={'重命名：' + title} onClick={() => rename(c)}><PenLine size={18}/></button>
            <button type="button" className="swipe archive" aria-label={'归档：' + title} onClick={() => void archive(c)}><Archive size={18}/></button>
            <button
              type="button"
              className={'card' + (c.id === ctx.chatId ? ' on' : '')}
              onClick={() => openConversation(c)}
              onPointerDown={event => pressDown(c.id, event)}
              onPointerMove={event => pressMove(c.id, event)}
              onPointerUp={() => pressUp(c.id)}
              onPointerCancel={() => pressUp(c.id, true)}
              onContextMenu={event => { event.preventDefault(); openSheet(c.id); }}
            ><span className="t">{title}</span><time>{listTime(c.lastMessageAt || c.createdAt)}</time></button>
            {state.sheet ? sheetMenu(c) : leavingSheetId === c.id && sheetMenu(c, true)}
          </div>;
        })}
        {!visible.length && <p className="hint">{convs.error ? '无法读取会话' : convs.loading ? '正在读取会话…' : q ? '没有匹配的会话' : '还没有会话'}</p>}
      </div>

      <div className="foot">
        <button type="button" className="sb-icon-btn" aria-label="设置" onClick={() => ctx.setPage('settings')}><Settings size={22}/></button>
        <div className="searchline"><input aria-label="搜索会话" placeholder="搜索" value={q} onChange={e => setQ(e.target.value)}/></div>
        <button type="button" className="sb-icon-btn" aria-label="退出" onClick={() => ctx.openLegacy('logout')}><LogOut size={22}/></button>
      </div>
      {/* C13.4d 归档提示：z5IdWQ 是全宽居中的绝对定位容器，条本身是贴合内容的 44 高胶囊 */}
      {archivedNote && <div className="archived-holder" role="status" aria-live="polite" data-testid="sb-archive-toast">
        <div className="archived-toast">
          <CircleCheck size={16} className="ok"/>
          <span>已归档</span>
          <i className="rule"/>
          <button type="button" className="undo" onClick={() => void undoArchive()}>撤销</button>
        </div>
      </div>}

      {/* C13.4c 重命名弹窗：BahWa 312 宽、r20、pad20、gap16，遮罩 #00000066（整屏） */}
      {renaming && <>
        <div className="rename-mask" onClick={() => setRenaming(null)}/>
        <form className="rename-dialog" role="dialog" aria-modal="true" aria-label="重命名会话" data-testid="sb-rename-dialog"
          onSubmit={event => { event.preventDefault(); void submitRename(); }}>
          <div className="title">重命名会话</div>
          <div className="field">
            <input ref={renameInput} aria-label="会话名称" value={renaming.value}
              onChange={event => setRenaming((current: Any) => current && {...current, value: event.target.value})}
              onKeyDown={event => { if (event.key === 'Escape') setRenaming(null); }}/>
            {renaming.value
              ? <button type="button" className="clear" aria-label="清空" onClick={() => { setRenaming((current: Any) => current && {...current, value: ''}); renameInput.current?.focus(); }}><CircleX size={14}/></button>
              : <i className="caret" aria-hidden="true"/>}
          </div>
          <div className="actions">
            <button type="button" className="cancel" onClick={() => setRenaming(null)}>取消</button>
            <button type="submit" className="save">保存</button>
          </div>
        </form>
      </>}
    </aside>
  </>;
}

function titleOf(c: Any) { return c?.title || '新的对话'; }
