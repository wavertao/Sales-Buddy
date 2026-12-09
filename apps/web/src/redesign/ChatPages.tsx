import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import {Archive,ArchiveRestore,ArrowDownUp,ArrowRight,ArrowUp,Bell,ChevronLeft,ChevronRight,Copy,FileText,ListTodo,LogOut,Menu,MessageCircle,Mic,MoreHorizontal,Plus,Search,Sparkles,SquarePen,ThumbsDown,ThumbsUp,Users,UsersRound} from 'lucide-react';
import type {Any} from './types';
import {relTime,useQuery} from './shared';
import {ChatBubble,CueAvatar} from './blocks';
import {MobileInputBar} from './VoiceInput';
import {useIsMobile,type Ctx} from './context';
import {MobileHeader,PcPageHeader} from './chrome';
import {AnswerContent} from '../AnswerContent';
import {SbSearch} from './SearchField';

function useChatSession(ctx: Ctx) {
  const {api, token} = ctx;
  const [messages, setMessages] = useState<Any[]>([]);
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [stream, setStream] = useState('');
  const [error, setError] = useState('');
  const [title, setTitle] = useState(ctx.chatTitle || '');
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const poll = useRef<any>(null);
  const messageList = useRef<HTMLDivElement>(null);
  const started = useRef(false);

  /** 草稿态（draft-xxx）：发第一条消息时先建会话，再走正常会话流程 */
  async function ensureConversation(): Promise<string | null> {
    if (!ctx.chatId) return null;
    if (!ctx.chatId.startsWith('draft-')) return ctx.chatId;
    const c = await api('/conversations', {method: 'POST', body: {kind: 'general'}});
    ctx.openChat(c.id, '新对话');
    return null;
  }

  async function load() {
    if (!ctx.chatId || ctx.chatId.startsWith('draft-')) return null;
    const c = await api('/conversations/' + ctx.chatId);
    setMessages(c.messages || []);
    if (c.title) setTitle(String(c.title).split('\n')[0]);
    return c;
  }
  useEffect(() => {
    started.current = false;
    setLoading(true);
    setError('');
    setMessages([]);
    if (!ctx.chatId || ctx.chatId.startsWith('draft-')) { setLoading(false); return; }
    void load().then((c: Any) => {
      if (c?.runs?.some((r: Any) => r.status === 'running')) {
        clearInterval(poll.current);
        poll.current = setInterval(async () => {
          try { const cur = await load(); if (!cur?.runs?.some((r: Any) => r.status === 'running')) clearInterval(poll.current); } catch { clearInterval(poll.current); }
        }, 1500);
      }
    }).catch((e: Error) => setError(e.message)).finally(() => setLoading(false));
    return () => { abort.current?.abort(); clearInterval(poll.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx.chatId]);

  async function sendText(text: string) {
    if (!text.trim() || sending || !ctx.chatId) return;
    if (ctx.chatId.startsWith('draft-')) {
      /* 草稿先把文本暂存，等新会话挂载后自动补发 */
      sessionStorage.setItem('sb-pending-question', text);
      setQuestion('');
      try { await ensureConversation(); } catch (e: Any) { setError(e.message); }
      return;
    }
    setSending(true);
    setBusy(true);
    setError('');
    setQuestion('');
    setStream('');
    try {
      const run = await api('/conversations/' + ctx.chatId + '/messages', {method: 'POST', body: {question: text}});
      setMessages(ms => [...ms, {id: run.userMessageId, role: 'user', content: text}]);
      abort.current = new AbortController();
      const res = await fetch('/api/runs/' + run.id + '/events', {headers: {Authorization: 'Bearer ' + token}, signal: abort.current.signal});
      if (!res.ok) throw Error('回答连接失败，请刷新会话查看记录');
      const reader = res.body!.getReader(), decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const {done, value} = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, {stream: true});
        let idx;
        while ((idx = buffer.indexOf('\n\n')) >= 0) {
          const frame = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          const data = frame.split('\n').find(l => l.startsWith('data: '));
          if (!data) continue;
          const event = JSON.parse(data.slice(6));
          if (event.type === 'answer_delta') setStream(s => s + event.data.text);
          if (event.type === 'answer_replace') setStream(event.data.text);
          if (event.type === 'run_failed') setError(event.data.message);
        }
      }
      await load();
      setStream('');
    } catch (e: Any) {
      setError(e.message);
    } finally {
      setStream('');
      setBusy(false);
      setSending(false);
    }
  }

  useEffect(() => {
    if (loading || started.current) return;
    const pending = sessionStorage.getItem('sb-pending-question');
    if (pending) {
      started.current = true;
      sessionStorage.removeItem('sb-pending-question');
      void sendText(pending);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading]);

  return {messages, question, setQuestion, busy, stream, error, title, loading, sending, sendText, messageList};
}

/** C17.14 PC 聊天记录 + 移动端会话列表 */
export function ChatListPage({ctx}: {ctx: Ctx}) {
  const mobile = useIsMobile();
  const [status, setStatus] = useState<'active' | 'archived'>('active');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState('');
  const convs = useQuery(() => ctx.api('/conversations' + (status === 'archived' ? '?archived=true' : '')), [ctx.user.id, status]);
  const rows = (convs.data || []).filter((c: Any) => !q || [c.title, c.scope?.objectId, c.lastQuestion, c.summary]
    .some((v: Any) => typeof v === 'string' && v.toLowerCase().includes(q.toLowerCase())));

  /** 新对话：打开一张草稿页，发第一条消息时才真正创建会话（不产生空「新的对话」） */
  function newChat() {
    ctx.openChat('draft-' + Date.now().toString(36), '新对话');
  }
  async function setArchived(c: Any, archived: boolean) {
    if (busy) return;
    setBusy(c.id);
    try {
      await ctx.api('/conversations/' + encodeURIComponent(c.id) + '/archive', {method: 'PATCH', body: {archived}});
      convs.reload();
      ctx.toast(archived ? '已归档「' + (c.title || '新的对话') + '」' : '已取消归档');
    } catch (error: Any) {
      ctx.toast(error.message || '操作失败，请重试');
    } finally { setBusy(''); }
  }
  const open = (c: Any) => { sessionStorage.removeItem('sb-pending-question'); ctx.openChat(c.id, c.title); };

  if (!mobile) {
    /* ---- C17.14 小Cue · 聊天记录 ---- */
    return <>
      <PcPageHeader ctx={ctx} title="聊天记录" description="小Cue · 全部历史会话，按标题、客户或摘要搜索"/>
      <div className="sb-chatlog">
        <div className="sb-chatlog-searchrow">
          <SbSearch fieldClassName="sb-chatlog-search" width={460} label="搜索会话" value={q} onChange={setQ}
            placeholder="搜索会话：标题、客户或摘要"/>
          <span className="sb-chatlog-count">共 {rows.length} 个会话</span>
        </div>
        <section className="sb-chatlog-card" aria-label="全部会话">
          <header className="sb-chatlog-head">
            <div className="l"><b>全部会话</b></div>
            <div className="r">
              <span className="sb-chatlog-sort"><ArrowDownUp size={12}/>按最近更新</span>
              <button type="button" className="sb-chatlog-new" onClick={() => void newChat()}><Plus size={13}/>新建会话</button>
            </div>
          </header>
          <div className="sb-chatlog-rows">
            {rows.map((c: Any) => <div key={c.id} className="sb-chatlog-row">
              <button type="button" className="open" onClick={() => open(c)}>
                <span className="t">
                  <b>{c.title || '新的对话'}</b>
                  <small>{c.lastQuestion || (c.scope?.objectId ? c.scope.objectId : '') || '暂无摘要'}</small>
                </span>
                <time>{relTime(c.lastMessageAt || c.createdAt)}</time>
              </button>
              <button type="button" className="more" aria-label={(status === 'archived' ? '取消归档：' : '归档会话：') + (c.title || '新的对话')}
                title={status === 'archived' ? '取消归档' : '归档会话'} disabled={busy === c.id}
                onClick={() => void setArchived(c, status !== 'archived')}>
                {status === 'archived' ? <ArchiveRestore size={14}/> : <Archive size={14}/>}
              </button>
            </div>)}
            {!rows.length && <p className="sb-empty">{convs.loading ? '正在读取会话…' : status === 'archived' ? '还没有归档会话。' : '还没有会话，点「新建会话」开始。'}</p>}
          </div>
        </section>
      </div>
    </>;
  }
  /* ---- 移动端会话列表（截图 1 版式：头部 对话 / 搜索框 + 新对话 / 白色会话卡） ---- */
  return <div className="sb-mcontent sb-chatlist-page">
    <MobileHeader ctx={ctx} title="对话"/>
    <div className="sb-chatlist-bar">
      <div className="sb-chatlist-search">
        <Search size={15} aria-hidden="true"/>
        <input type="search" aria-label="搜索会话" placeholder="搜索" value={q} onChange={e => setQ(e.target.value)}/>
        <kbd aria-hidden="true">⌘ K</kbd>
      </div>
      <button type="button" className="sb-chatlist-new" onClick={() => void newChat()}><Plus size={15}/>新对话</button>
    </div>
    <div className="sb-chatlist">
      {rows.map((c: Any) => <button key={c.id} className="sb-chatlist-card" onClick={() => open(c)}>
        <span className="ico"><MessageCircle size={16}/></span>
        <span className="t"><b>{c.title || '新的对话'}</b><small>{relTime(c.lastMessageAt || c.createdAt)}</small></span>
        <ChevronRight size={16} className="chev"/>
      </button>)}
      {!rows.length && <p className="sb-empty">{convs.loading ? '正在读取会话…' : '还没有会话，点「新对话」开始。'}</p>}
    </div>
  </div>;
}

const QUICK_PROMPTS = [
  {label: '看今天的待办', icon: ListTodo, prompt: '看今天的待办'},
  {label: 'CATL 报价单什么状态', icon: FileText, prompt: '宁德时代 CATL 的报价单现在是什么状态？'},
  {label: '把这条进展写成日报', icon: Sparkles, prompt: '把最近的进展帮我写成今日日报'},
  {label: '要不要发起协同评估', icon: UsersRound, prompt: '宁德时代 Q3 追加项目要不要发起协同评估？'},
];

function greeting(name: string) {
  const hour = Number(new Date().toLocaleString('en-GB', {timeZone: 'Asia/Shanghai', hour: '2-digit', hour12: false}));
  return hour < 12 ? '上午好，' + name : hour < 18 ? '下午好，' + name : '晚上好，' + name;
}

/** C01.30 新对话（默认）：居中空态 + 建议提问（pen Oi3x0 / gSG6S） */
function ChatEmptyState({ctx, onPick}: {ctx: Ctx; onPick: (text: string) => void}) {
  const home = useQuery(() => ctx.api('/home-workbench'), [ctx.user.id]);
  const today = home.data?.tasks?.length || 0;
  const meetings = home.data?.schedule?.length || 0;
  const hint = today || meetings
    ? `今天 ${today} 条待办、${meetings} 场会要准备。说一句，或从下面挑一个开始。`
    : '说一句，或从下面挑一个开始。';
  return <div className="sb-chat-empty">
    <CueAvatar size={44}/>
    <h2>{greeting(ctx.user.name || '')}</h2>
    <p>{hint}</p>
    <div className="sb-quick">
      {QUICK_PROMPTS.map(item => <button key={item.label} type="button" onClick={() => onPick(item.prompt)}>
        <item.icon size={14}/><span>{item.label}</span><ChevronRight size={13}/>
      </button>)}
    </div>
  </div>;
}

export function ChatPage({ctx, conversation}: {ctx: Ctx; conversation?: Any}) {
  const mobile = useIsMobile();
  /* 新建会话时已由 RedesignApp 建好会话；这里只做默认标题，不再自行创建 */
  const s = useChatSession(ctx);
  const [creating, setCreating] = useState(false);
  function startNewChat() {
    if (creating) return;
    setCreating(true);
    ctx.openChat('draft-' + Date.now().toString(36), '新对话');
    setCreating(false);
  }
  useLayoutEffect(() => {
    const list = s.messageList.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [mobile, s.messageList, s.messages, s.stream, s.busy]);
  const quote = ctx.quote?.title || ctx.quote?.name;
  if (!mobile) {
    /* ---- C17.13 小Cue · 新对话（pen zKstd） ----
     * Header 56 高 pad[0,20]：返回 36 + 标题「新对话」16/700 + 说明 12 灰；右侧 通知（红点）/更多 36
     * 对话区：pad[4,20,16,20] 居中；空态 620 宽 gap14（头像 44 / 问候 20/700 / 说明 13 / 建议胶囊 34 高 r999）
     * 输入区：132 高居中；Input Box 760 宽 r24 1px 描边 pad10 gap8 → 文本区 44 高 pad[0,12] 占位 14 / 控件行（+ 40×32 · mic 32 · 发送 36） */
    const empty = !s.loading && !s.messages.length && !s.busy && !s.error;
    return <div className="sb-chatmain sb-pc-chat">
      <header className="sb-pc-chat-header">
        <div className="l">
          <button type="button" className="sb-icon-btn" aria-label="返回" onClick={ctx.goBack}><ChevronLeft size={18}/></button>
          <h1>新对话</h1>
          <span className="desc">小Cue · 还没开始的对话</span>
        </div>
        <div className="r">
          <button type="button" className="sb-icon-btn sb-notice" aria-label="通知" onClick={() => ctx.setPage('notify')}><Bell size={18}/></button>
          <button type="button" className="sb-icon-btn" aria-label="更多" onClick={ctx.openMenu}><MoreHorizontal size={18}/></button>
        </div>
      </header>
      <div className="sb-pc-chat-body">
        {empty
          ? <div className="sb-pc-chat-empty">
            <CueAvatar size={44}/>
            <h2>{greeting(ctx.user.name || '')}</h2>
            <p>我是小Cue。说一句或选一个开始。</p>
            <div className="sb-pc-chat-suggests">
              {['看今天的待办', 'CATL 报价单什么状态', '把这条进展写成日报', '要不要发起协同评估'].map(text => <button key={text} type="button" onClick={() => void s.sendText(text)}>{text}</button>)}
            </div>
          </div>
          : <div className="sb-pc-chat-scroll" ref={s.messageList}>
            <div className="sb-pc-chat-col">
              {s.messages.map((m: Any) => m.role === 'user'
                ? <div className="sb-msguser" key={m.id}><div className="b">{m.content}</div><span className="meta">{new Date().toLocaleTimeString('zh-CN', {hour: '2-digit', minute: '2-digit', hour12: false})} · <Copy size={12}/></span></div>
                : <div className="sb-msgai" key={m.id}>
                  <div className="body"><AnswerContent content={m.content || m.text || ''}/></div>
                  <div className="actions">
                    <button aria-label="复制"><Copy size={15}/></button>
                    <button aria-label="点赞"><ThumbsUp size={15}/></button>
                    <button aria-label="点踩"><ThumbsDown size={15}/></button>
                  </div>
                </div>)}
              {s.busy && <div className="sb-msgai">
                <div className="body">{s.stream ? <AnswerContent streaming content={s.stream}/> : <span style={{color: 'var(--sb-text-2)', display: 'flex', gap: 8, alignItems: 'center'}}><Sparkles size={15}/>小Cue 正在整理回答…</span>}</div>
              </div>}
              {s.error && <p className="sb-empty">{s.error}</p>}
            </div>
          </div>}
      </div>
      <div className="sb-pc-chat-input">
        <form className="sb-pc-chat-box" onSubmit={e => { e.preventDefault(); void s.sendText(s.question); }}>
          <div className="sb-pc-chat-field">
            <textarea aria-label="发送消息" placeholder="问点什么，或说一句要办的事…" value={s.question} disabled={s.loading} onChange={e => s.setQuestion(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void s.sendText(s.question); } }}/>
          </div>
          <div className="sb-pc-chat-ctl">
            <button type="button" className="attach" aria-label="添加附件"><Plus size={16}/></button>
            <span className="right">
              <button type="button" className="mic" aria-label="语音输入"><Mic size={16}/></button>
              <button type="submit" className="send" aria-label="发送" disabled={!s.question.trim() || s.sending}><ArrowUp size={16}/></button>
            </span>
          </div>
        </form>
      </div>
    </div>;
  }
  return <>
    <div className="sb-mcontent sb-mobile-chat sb-chat30">
      <div className="sb-mheader sb-chat-empty-header">
        <div className="grp">
          <button className="sb-icon-btn is-bg" aria-label="打开菜单" onClick={ctx.openDrawer}><Menu size={18}/></button>
          {/* pen IEWji > KAHXx：新建会话按钮，square-pen 18 */}
          <button className="sb-icon-btn is-bg" aria-label="新建会话" onClick={() => void startNewChat()} disabled={creating}><SquarePen size={18}/></button>
        </div>
        {/* pen XPidZ：页面标题固定「新对话」16/700 */}
        <div className="title">新对话</div>
        <div className="grp">
          <button className="sb-icon-btn" aria-label="通知" onClick={() => ctx.setPage('notify')}><Bell size={18}/></button>
          <button className="sb-icon-btn is-bg" aria-label="退出" onClick={() => ctx.openLegacy('logout')}><LogOut size={18}/></button>
        </div>
      </div>
      {quote && <div className="sb-quote">
        <span className="badge"><Sparkles size={14}/></span>
        <span className="qt">来自：{quote}</span>
        <ChevronRight size={12} style={{color: 'var(--sb-text-2)'}}/>
      </div>}
      {!s.loading && !s.messages.length && !s.busy && !s.error
        ? <ChatEmptyState ctx={ctx} onPick={text => void s.sendText(text)}/>
        : null}
      {s.loading || s.messages.length || s.busy ? <div className="sb-bubbles" ref={s.messageList}>
        {s.messages.map((m: Any) => <ChatBubble key={m.id} message={{role: m.role, content: m.role === 'assistant' ? <AnswerContent content={m.content || m.text || ''}/> : (m.content || '')}}/>)}
        {s.busy && <div className="sb-brow">
          <div className="sb-bubble ai">
            {s.stream ? <div className="md"><AnswerContent streaming content={s.stream}/></div> : <p style={{display: 'flex', alignItems: 'center', gap: 6, color: 'var(--sb-text-2)'}}><Sparkles size={14}/>小Cue 正在整理回答…</p>}
          </div>
        </div>}
        {s.error && <p className="sb-empty">{s.error}</p>}
      </div> : null}
    </div>
    {/* 标准对话框：与客户经营页同一套（默认 366×48），高度按 C01.30 的 52 覆盖 */}
    <MobileInputBar placeholder="输入指令或点击语音" height={52} onSend={text => void s.sendText(text)}/>
  </>;
}
