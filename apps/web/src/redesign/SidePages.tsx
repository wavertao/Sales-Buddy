import React,{useState} from 'react';
import {Bell,ChevronRight} from 'lucide-react';
import type {Any} from './types';
import {relTime,useQuery} from './shared';
import {type Ctx,useIsMobile} from './context';
import {MobileHeader} from './chrome';
import {MobileInputBar} from './CrmPages';

async function openCue(ctx: Ctx, cue: Any) {
  const result = await ctx.api('/magic-cues/' + cue.id + '/conversation', {method: 'POST', body: {}});
  const id = result?.conversation?.id || result?.id;
  if (id) ctx.openChat(id, cue.title, {title: cue.title});
}

export function NotifyPage({ctx}: {ctx: Ctx}) {
  const mobile = useIsMobile();
  const home = useQuery(() => ctx.api('/home-workbench'), [ctx.user.id]);
  const cues: Any[] = (home.data?.cues?.records || []).filter((c: Any) => c.status !== 'completed');
  const list = <div style={{display: 'flex', flexDirection: 'column', gap: 12}}>
    {cues.map((c: Any) => <button className="sb-notice" key={c.id} onClick={() => void openCue(ctx, c)}>
      <span className="tr"><Bell size={18} style={{color: 'var(--sb-text-2)'}}/><b>{c.title}</b><time>{relTime(c.createdAt)}</time></span>
      <span className="pr"><i/><p>{c.description}</p><ChevronRight size={16} style={{color: 'var(--sb-text-2)'}}/></span>
    </button>)}
    {!cues.length && <p className="sb-empty">{home.loading ? '正在读取通知…' : '没有新的通知。'}</p>}
  </div>;
  if (!mobile) return <>
    <div className="sb-pcheader"><div className="l"><h1>通知</h1><span className="desc">来自 CRM 与 AI 的提醒</span></div></div>
    <div style={{padding: '0 20px 20px', maxWidth: 900}}>{list}</div>
  </>;
  return <div className="sb-mcontent no-nav">
    <MobileHeader ctx={ctx} title="通知" back="home"/>
    {list}
    <MobileInputBar noNav placeholder="说一句，或问点什么…" onSend={(t) => { void ctx.api('/conversations', {method: 'POST', body: {kind: 'general'}}).then((c: Any) => { sessionStorage.setItem('sb-pending-question', t); ctx.openChat(c.id, t.slice(0, 16)); }); }}/>
  </div>;
}

const LANGUAGES = [['zh', '简体中文', '界面与 AI 回复都用中文'], ['en', 'English', 'Interface and AI replies in English'], ['system', '跟随系统', '按手机语言自动切换']];
const TONES = ['专业严谨', '亲切随和', '简洁高效'];

export function SettingsPage({ctx}: {ctx: Ctx}) {
  const mobile = useIsMobile();
  const [lang, setLang] = useState(() => localStorage.getItem('sb-language') || 'zh');
  const [tone, setTone] = useState(() => localStorage.getItem('sb-tone') || '亲切随和');
  const [name, setName] = useState(() => localStorage.getItem('sb-assistant-name') || '小Cue');
  const [call, setCall] = useState(() => localStorage.getItem('sb-assistant-call') || '小小');
  function save(k: string, v: string) { localStorage.setItem(k, v); ctx.toast('已保存'); }
  const body = <>
    <section className="sb-settings">
      <h4>语言 / Language</h4>
      {LANGUAGES.map(([id, title, hint]) => <button key={id} className={'sb-opt' + (lang === id ? ' on' : '')} onClick={() => { setLang(id); save('sb-language', id); }}>
        <span className="radio">{lang === id && <i/>}</span>
        <span className="t"><b>{title}</b><small>{hint}</small></span>
      </button>)}
    </section>
    <section className="sb-settings">
      <h4>助手偏好</h4>
      <button className="sb-row" onClick={() => { const v = prompt('助手名字', name); if (v?.trim()) { setName(v.trim()); save('sb-assistant-name', v.trim()); } }}>
        <span className="l">助手名字</span><span className="r">{name}<ChevronRight size={14}/></span>
      </button>
      <button className="sb-row" onClick={() => { const v = prompt('对你的称呼', call); if (v?.trim()) { setCall(v.trim()); save('sb-assistant-call', v.trim()); } }}>
        <span className="l">对你的称呼</span><span className="r">{call}<ChevronRight size={14}/></span>
      </button>
      <button className="sb-row" onClick={() => { const next = TONES[(TONES.indexOf(tone) + 1) % TONES.length]; setTone(next); save('sb-tone', next); }}>
        <span className="l">对话语气</span><span className="r">{tone}<ChevronRight size={14}/></span>
      </button>
    </section>
    <section className="sb-settings">
      <h4>其他</h4>
      <button className="sb-row" onClick={() => ctx.setPage('notify')}>
        <span style={{display: 'flex', flexDirection: 'column', textAlign: 'left'}}><span className="l">通知设置</span><span className="sub">通知类型、免打扰时段</span></span>
        <ChevronRight size={14} style={{color: 'var(--sb-text-2)'}}/>
      </button>
      <button className="sb-row" onClick={() => ctx.toast('推荐偏好已按当前点赞 / 点踩记录生成')}>
        <span style={{display: 'flex', flexDirection: 'column', textAlign: 'left'}}><span className="l">推荐偏好</span><span className="sub">已减少的类型与恢复</span></span>
        <ChevronRight size={14} style={{color: 'var(--sb-text-2)'}}/>
      </button>
    </section>
  </>;
  if (!mobile) return <>
    <div className="sb-pcheader"><div className="l"><h1>设置</h1><span className="desc">语言、助手偏好与通知</span></div></div>
    <div style={{padding: '0 20px 20px', maxWidth: 620, display: 'flex', flexDirection: 'column', gap: 16}}>{body}</div>
  </>;
  return <div className="sb-mcontent no-nav">
    <MobileHeader ctx={ctx} title="设置" back="home"/>
    {body}
    <MobileInputBar noNav placeholder="说一句，或问点什么…" onSend={(t) => { void ctx.api('/conversations', {method: 'POST', body: {kind: 'general'}}).then((c: Any) => { sessionStorage.setItem('sb-pending-question', t); ctx.openChat(c.id, t.slice(0, 16)); }); }}/>
  </div>;
}
