import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import {ArrowUp,ChevronRight,Copy,MessageCircle,Plus,Share2,Sparkles,ThumbsDown,ThumbsUp} from 'lucide-react';
import type {Any} from './types';
import {relTime,useQuery} from './shared';
import {ChatBubble} from './blocks';
import {useIsMobile,type Ctx} from './context';
import {MobileHeader} from './chrome';
import {AnswerContent} from '../AnswerContent';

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

  async function load() {
    if (!ctx.chatId) return null;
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
    if (!ctx.chatId) { setLoading(false); return; }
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

export function ChatListPage({ctx}: {ctx: Ctx}) {
  const mobile = useIsMobile();
  const convs = useQuery(() => ctx.api('/conversations'), [ctx.user.id]);
  const [q, setQ] = useState('');
  const rows = (convs.data || []).filter((c: Any) => !q || (c.title || '').includes(q));
  async function newChat() {
    const c = await ctx.api('/conversations', {method: 'POST', body: {kind: 'general'}});
    ctx.openChat(c.id, '新的对话');
  }
  const search = <div style={{display: 'flex', alignItems: 'center', gap: 8}}>
    <input aria-label="搜索会话" placeholder="搜索会话" value={q} onChange={e => setQ(e.target.value)}
      style={{flex: 1, height: 40, padding: '0 14px', borderRadius: 999, background: '#fff', fontSize: 13}}/>
    <button className="sb-btn-primary" style={{height: 36, padding: '0 12px'}} onClick={() => void newChat()}><Plus size={14}/>新对话</button>
  </div>;
  const list = <div className="sb-chatlist">
    {rows.map((c: Any) => <button key={c.id} onClick={() => { sessionStorage.removeItem('sb-pending-question'); ctx.openChat(c.id, c.title); }}>
      <span className="sb-avatar sm" style={{background: '#EEF1FF', color: 'var(--sb-primary)'}}><MessageCircle size={16}/></span>
      <span className="t"><b>{c.title || '新的对话'}</b><small>{c.scope?.objectId ? c.scope.objectId + ' · ' : ''}{relTime(c.lastMessageAt || c.createdAt)}</small></span>
      <ChevronRight size={16} style={{color: 'var(--sb-text-2)'}}/>
    </button>)}
    {!rows.length && <p className="sb-empty">{convs.loading ? '正在读取会话…' : '还没有会话，点「新对话」开始。'}</p>}
  </div>;
  if (!mobile) return <>
    <div className="sb-pcheader">
      <div className="l"><h1>对话</h1><span className="desc">所有会话与旁聊</span></div>
      <div className="r"><button className="sb-icon-btn" aria-label="新对话" onClick={() => void newChat()}><Plus size={18}/></button></div>
    </div>
    <div style={{padding: '0 20px 20px', maxWidth: 900, display: 'flex', flexDirection: 'column', gap: 12}}>{search}{list}</div>
  </>;
  return <div className="sb-mcontent">
    <MobileHeader ctx={ctx} title="对话"/>
    {search}{list}
  </div>;
}

export function ChatPage({ctx}: {ctx: Ctx}) {
  const mobile = useIsMobile();
  const s = useChatSession(ctx);
  useLayoutEffect(() => {
    const list = s.messageList.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [mobile, s.messageList, s.messages, s.stream, s.busy]);
  const quote = ctx.quote?.title || ctx.quote?.name;
  if (!mobile) {
    return <div className="sb-chatmain">
      <div className="sb-chatheader">
        <span className="t">{s.title || '对话'}<ChevronRight size={16}/></span>
        <span className="r">
          <button className="sb-icon-btn" aria-label="分享"><Share2 size={17}/></button>
          <button className="sb-icon-btn" aria-label="更多"><ThumbsUp size={17}/></button>
        </span>
      </div>
      <div className="sb-chatscroll" ref={s.messageList}>
        <div className="sb-chatcol">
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
          {!s.loading && !s.messages.length && !s.busy && <p className="sb-empty">这次想聊些什么？</p>}
        </div>
      </div>
      <div className="sb-chatinput">
        <form className="sb-chatbox" onSubmit={e => { e.preventDefault(); void s.sendText(s.question); }}>
          <textarea aria-label="发送消息" placeholder="继续追问，或补充客户反馈…" value={s.question} disabled={s.loading} onChange={e => s.setQuestion(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void s.sendText(s.question); } }}/>
          <div className="row">
            <span className="l"><Plus size={16}/><MessageCircle size={16}/></span>
            <button className="send" type="submit" aria-label="发送" disabled={!s.question.trim() || s.sending}><ArrowUp size={16}/></button>
          </div>
        </form>
      </div>
    </div>;
  }
  return <>
    <div className="sb-mcontent with-input sb-mobile-chat">
      <MobileHeader ctx={ctx} small title={s.title || '对话'} back="chats"/>
      {quote && <div className="sb-quote">
        <span className="badge"><Sparkles size={14}/></span>
        <span className="qt">来自：{quote}</span>
        <ChevronRight size={12} style={{color: 'var(--sb-text-2)'}}/>
      </div>}
      <div className="sb-bubbles" ref={s.messageList}>
        {s.messages.map((m: Any) => <ChatBubble key={m.id} message={{role: m.role, content: m.role === 'assistant' ? <AnswerContent content={m.content || m.text || ''}/> : (m.content || '')}}/>)}
        {s.busy && <div className="sb-brow">
          <div className="sb-bubble ai">
            {s.stream ? <div className="md"><AnswerContent streaming content={s.stream}/></div> : <p style={{display: 'flex', alignItems: 'center', gap: 6, color: 'var(--sb-text-2)'}}><Sparkles size={14}/>小Cue 正在整理回答…</p>}
          </div>
        </div>}
        {s.error && <p className="sb-empty">{s.error}</p>}
        {!s.loading && !s.messages.length && !s.busy && <p className="sb-empty">这次想聊些什么？</p>}
      </div>
    </div>
    <form className="sb-minput" onSubmit={e => { e.preventDefault(); void s.sendText(s.question); }}>
      <button type="button" aria-label="更多"><Plus size={18}/></button>
      <input aria-label="发消息" placeholder="发消息" value={s.question} disabled={s.loading} onChange={e => s.setQuestion(e.target.value)}/>
      <button className="send" type="submit" aria-label="发送" disabled={!s.question.trim() || s.sending}><ArrowUp size={16}/></button>
    </form>
  </>;
}
