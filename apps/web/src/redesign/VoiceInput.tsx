/**
 * 移动端语音输入：录音 → 转写 → 回填输入框 → 发送（进入多轮会话）。
 *
 * 转写优先级：
 *   1. 浏览器原生 SpeechRecognition（Chrome/Edge，实时出字，零成本）
 *   2. 后端 /api/asr（MediaRecorder 录音上传，跨端，需要配置 ASR_* 环境变量）
 *   3. 都不可用时录音并提示，把音频留在页面上供人工处理
 */
import React, {useEffect, useRef, useState} from 'react';
import {ArrowUp, LoaderCircle, Mic, MicOff, Plus, Sparkles, Trash2} from 'lucide-react';

type Any = any;

export type VoiceMode = 'native' | 'server' | 'unsupported';

export function voiceAvailability(): VoiceMode {
  if (typeof window === 'undefined') return 'unsupported';
  const SR = (window as Any).SpeechRecognition || (window as Any).webkitSpeechRecognition;
  if (SR) return 'native';
  if (typeof (window as Any).MediaRecorder !== 'undefined') return 'server';
  return 'unsupported';
}

type VoiceState = {
  recording: boolean;
  transcript: string;
  error: string;
  /** 录音/识别期间给输入框的实时文本 */
  live: string;
  /** 最终结果，消费后清空 */
  result: string;
  mode: VoiceMode;
  start: () => void;
  stop: () => void;
  cancel: () => void;
  consume: () => void;
};

export function useVoiceInput(onCommitted?: (text: string) => void): VoiceState {
  const [recording, setRecording] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [live, setLive] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState('');
  const [mode] = useState<VoiceMode>(() => voiceAvailability());

  const recognition = useRef<Any>(null);
  const recorder = useRef<Any>(null);
  const chunks = useRef<Blob[]>([]);
  const finalText = useRef('');
  const started = useRef(false);

  useEffect(() => () => {
    try { recognition.current?.abort?.(); } catch { /* 忽略 */ }
    try { recorder.current?.stop?.(); } catch { /* 忽略 */ }
  }, []);

  async function transcribe(blob: Blob) {
    const res = await fetch('/api/asr', {method: 'POST', headers: {'Content-Type': blob.type || 'audio/webm'}, body: blob});
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || '语音转写失败');
    return String(data.text || '').trim();
  }

  function fallbackToServer() {
    // 原生识别在本浏览器不可用（例如 iOS / 微信）时，退回录音上传
    if (typeof (window as Any).MediaRecorder !== 'undefined') {
      setMode0('server');
      return true;
    }
    return false;
  }

  const [effectiveMode, setMode0] = useState<VoiceMode>(mode);

  function start() {
    if (started.current) return;
    setError('');
    setTranscript('');
    setLive('');
    finalText.current = '';
    started.current = true;
    if (effectiveMode === 'native') {
      const SR = (window as Any).SpeechRecognition || (window as Any).webkitSpeechRecognition;
      const rec = new SR();
      rec.lang = 'zh-CN';
      rec.continuous = true;
      rec.interimResults = true;
      rec.onresult = (event: Any) => {
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const part = event.results[i][0].transcript;
          if (event.results[i].isFinal) finalText.current += part;
          else interim += part;
        }
        setTranscript(finalText.current);
        setLive((finalText.current + interim).trim());
      };
      rec.onerror = (event: Any) => {
        if (event.error === 'aborted') return;
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          setError('没有麦克风权限，请在浏览器设置中允许');
        } else if (fallbackToServer()) {
          started.current = false;
          start();
          return;
        } else {
          setError('语音识别不可用：' + event.error);
        }
        setRecording(false);
      };
      rec.onend = () => {
        setRecording(false);
        const text = finalText.current.trim();
        if (text) { setResult(text); onCommitted?.(text); }
        setLive('');
      };
      recognition.current = rec;
      try { rec.start(); setRecording(true); } catch (e: Any) { setError(e.message || '无法启动语音识别'); started.current = false; }
      return;
    }
    if (effectiveMode === 'server') {
      navigator.mediaDevices.getUserMedia({audio: true}).then(stream => {
        const rec = new (window as Any).MediaRecorder(stream);
        chunks.current = [];
        rec.ondataavailable = (event: Any) => { if (event.data?.size) chunks.current.push(event.data); };
        rec.onstop = async () => {
          stream.getTracks().forEach((track: Any) => track.stop());
          setRecording(false);
          const blob = new Blob(chunks.current, {type: rec.mimeType || 'audio/webm'});
          if (!blob.size) { setLive(''); return; }
          setLive('正在转写…');
          try {
            const text = await transcribe(blob);
            if (text) { setResult(text); onCommitted?.(text); }
            else setError('没有识别到语音内容');
          } catch (e: Any) {
            setError(e.message || '语音转写失败');
          } finally { setLive(''); }
        };
        recorder.current = rec;
        rec.start();
        setRecording(true);
      }).catch((e: Any) => {
        setError(e?.name === 'NotAllowedError' ? '没有麦克风权限，请在浏览器设置中允许' : '无法访问麦克风');
        started.current = false;
      });
      return;
    }
    setError('当前浏览器不支持语音输入，请使用 Chrome 或 Edge');
    started.current = false;
  }

  function stop() {
    started.current = false;
    try { recognition.current?.stop?.(); } catch { /* 忽略 */ }
    try { if (recorder.current?.state === 'recording') recorder.current.stop(); } catch { /* 忽略 */ }
  }

  function cancel() {
    started.current = false;
    finalText.current = '';
    setTranscript(''); setLive(''); setResult('');
    try { recognition.current?.abort?.(); } catch { /* 忽略 */ }
    try { if (recorder.current?.state === 'recording') recorder.current.stop(); } catch { /* 忽略 */ }
    setRecording(false);
  }

  function consume() { setResult(''); }

  return {recording, transcript, error, live, result, mode: effectiveMode, start, stop, cancel, consume};
}

const RECORD_SECONDS_LIMIT = 60;

/** 兜底润色（模型不可用时）：去口头填充词、并重复标点、补句末标点。 */
export function polishTextLocally(raw: string): string {
  let t = raw.replace(/\s+/g, ' ').trim();
  t = t.replace(/^(?:嗯+|呃+|额+|啊+|然后呢|就是说)[，,、\s]*/g, '');
  t = t.replace(/([，,])[，,]+/g, '$1').replace(/(?:^|[，,、])(?:嗯+|呃+|那个)(?=[，,、])/g, '');
  t = t.replace(/([。！？；])\1+/g, '$1').replace(/^[，,。]/, '');
  if (t && !/[。！？.!?]$/.test(t)) t += '。';
  return t;
}

export async function polishText(raw: string): Promise<{text: string; source: 'model' | 'local'; error?: string}> {
  try {
    const res = await fetch('/api/polish', {
      method: 'POST',
      headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + (localStorage.getItem('sb-token') || '')},
      body: JSON.stringify({text: raw}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || '润色失败');
    const text = String(data.text || '').trim();
    if (!text) throw new Error('模型没有返回结果');
    return {text, source: 'model'};
  } catch (e: Any) {
    return {text: polishTextLocally(raw), source: 'local', error: e.message};
  }
}

const LONG_TEXT_THRESHOLD = 40;

/** 文本域高度随内容自适应（上限 max 像素，超出滚动） */
function autoGrow(el: HTMLTextAreaElement, max = 132) {
  el.style.height = 'auto';
  const next = Math.min(el.scrollHeight, max);
  el.style.height = next + 'px';
  el.style.overflowY = el.scrollHeight > max ? 'auto' : 'hidden';
}

/**
 * 移动端标准对话框（全站复用）。
 *
 * 视觉与交互沿用客户经营页已上线的那一版：
 *   - 默认：366×48、r999、$crm-card 底 + $crm-border 描边、pad[0,8,0,14]、gap8，固定定位（导航上方 72 / 无导航 16）
 *   - 录音中：366×48 r24 录音条（删除 / 计时 / 波形 / 停止 / 发送）；长文本：366 r22 卡片（文本框 + 更多 / 润色 / 语音 / 发送）
 *   - 语音：原生 SpeechRecognition → /api/asr → 提示；润色：/api/polish → 本地规则兜底
 *
 * 各页面不需要写样式，直接 `<MobileInputBar />` 即默认尺寸；需要时用 width/height/bottom 等覆盖：
 *   `<MobileInputBar height={52} width={358} noNav />`
 */
export type VoiceComposerProps = {
  onSend: (text: string) => void;
  placeholder?: string;
  /** 底部胶囊宽度：默认 min(366px, 100% − 24px) */
  width?: number | string;
  /** 底部胶囊高度：默认 48 */
  height?: number;
  /** 距底距离：默认 72px（有底部导航），noNav 时 16px */
  bottom?: number | string;
  /** 页面没有底部导航时使用 */
  noNav?: boolean;
  /** 固定定位时的层级 */
  zIndex?: number;
  /** 覆盖输入框圆角，默认 999 */
  radius?: number;
  className?: string;
  autoFocus?: boolean;
};

function cssSize(v: number | string | undefined) {
  return v === undefined ? undefined : typeof v === 'number' ? v + 'px' : v;
}

export function VoiceComposer({onSend, placeholder = '说一句，或问点什么…', width, height, bottom, noNav, zIndex, radius, className, autoFocus}: VoiceComposerProps) {
  /* 用 CSS 变量把页面级尺寸传给 .sb-minput，不改默认样式 */
  const hostStyle: React.CSSProperties = {};
  const vars = hostStyle as React.CSSProperties & Record<string, string | number | undefined>;
  if (width !== undefined) vars['--sb-input-w'] = cssSize(width);
  if (height !== undefined) vars['--sb-input-h'] = cssSize(height);
  if (bottom !== undefined) vars['--sb-input-bottom'] = cssSize(bottom);
  if (zIndex !== undefined) vars['--sb-input-z'] = zIndex;
  if (radius !== undefined) vars['--sb-input-r'] = cssSize(radius);
  const [text, setText] = useState('');
  const [seconds, setSeconds] = useState(0);
  const [pending, setPending] = useState<Any>(null);
  const voice = useVoiceInput(transcript => setPending({raw: transcript, minutes: seconds}));
  const timer = useRef<Any>(null);

  useEffect(() => {
    if (!voice.recording) { clearInterval(timer.current); return; }
    timer.current = setInterval(() => setSeconds(s => {
      if (s + 1 >= RECORD_SECONDS_LIMIT) { voice.stop(); return RECORD_SECONDS_LIMIT; }
      return s + 1;
    }), 1000);
    return () => clearInterval(timer.current);
  }, [voice.recording]);

  useEffect(() => {
    if (!voice.result) return;
    const raw = voice.result.trim();
    voice.consume();
    if (!raw) return;
    setPending({raw, minutes: seconds});
    setPolishedSource('');
    setText(prev => {
      const base = prev.trimEnd();
      if (!base) return raw;
      const sep = /[。！？.!?，,；;]$/.test(base) ? '' : '，';
      return base + sep + raw;
    });
    setExpanded(true);
  }, [voice.result]);

  useEffect(() => { if (voice.error) setPending(null); }, [voice.error]);

  function send() {
    const content = (text || pending?.raw || '').trim();
    if (!content) return;
    if (pending) setPending(null);
    onSend(content);
    setText('');
    setPolishedSource('');
    setExpanded(false);
  }

  const [polishing, setPolishing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [polishedSource, setPolishedSource] = useState(''); // 上次润色结果，用于判定「已润色」
  const [polishNote, setPolishNote] = useState('');
  const editText = text || pending?.raw || '';

  async function runPolish() {
    const source = (text || pending?.raw || '').trim();
    if (!source || polishing) return;
    setPolishing(true);
    setPolishNote('');
    try {
      const result = await polishText(source);
      setText(result.text);
      setPolishedSource(result.text);
      setPolishNote(result.source === 'model' ? '已用模型润色，可再次润色或继续编辑' : '模型润色失败，已使用本地规则（' + (result.error || '') + '），可重试');
    } finally { setPolishing(false); }
  }
  useEffect(() => { if (text.length >= LONG_TEXT_THRESHOLD) setExpanded(true); }, [text.length]);
  const polished = Boolean(polishedSource && text.trim() === polishedSource.trim());
  const hasText = editText.trim().length > 0;
  const hostClass = ['sb-minput-host', noNav ? 'no-nav' : '', className || ''].filter(Boolean).join(' ');
  return <div className={hostClass} style={hostStyle}>
    {/* C13.3 录音条：366×48 胶囊，替换输入栏 */}
    {voice.recording && <div className="sb-vrec-bar" role="status" aria-label="正在录音">
      <button type="button" className="del" aria-label="删除录音" onClick={() => { voice.cancel(); setPending(null); setSeconds(0); }}><Trash2 size={18}/></button>
      <span className="time">0:{String(seconds).padStart(2, '0')}</span>
      <span className="wave" aria-hidden="true">{Array.from({length: 26}, (_, i) => <i key={i} style={{height: [6,10,16,22,14,20,9,24,18,12,20,8,16,24,10,18,14,22,9,15,20,11,17,7,13,21][i] + 'px', animationDelay: (i % 8) * 0.08 + 's'}}/>)}</span>
      <button type="button" className="stop" aria-label="停止录音" onClick={voice.stop}><i/></button>
      <button type="button" className="send" aria-label="结束本次录音" onClick={voice.stop}><ArrowUp size={16}/></button>
    </div>}


    {/* C13.8 长文本输入框：与底部输入栏是同一个输入，展开态；此刻不渲染底部胶囊 */}
    {!voice.recording && expanded && <div className="sb-longbox" aria-label="输入内容">
      <textarea className="text" rows={1} value={text} aria-label="输入内容" placeholder={placeholder}
        onChange={e => { setText(e.target.value); setPolishedSource(''); autoGrow(e.currentTarget); }}
        ref={el => { if (el) autoGrow(el); }}
        onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); } }}/>
      <div className="tools">
        <button type="button" className="plus" aria-label="更多"><Plus size={18}/></button>
        <button type="button" className={'polish' + (polishing ? ' busy' : '') + (polished ? ' done' : '')}
          disabled={polishing || !hasText} onClick={() => void runPolish()}
          title={polished ? '再润色一次' : '润色当前文本'} aria-label={polished ? '再润色一次' : '润色'}>
          {polishing ? <LoaderCircle size={12} className="spin"/> : <Sparkles size={12}/>}{polishing ? '润色中…' : polished ? '再润色' : '润色'}
        </button>
        <span className="spacer"/>
        <button type="button" className="mic" aria-label="继续录音" title="按住继续说话，识别结果会追加到末尾"
          onPointerDown={e => { e.preventDefault(); setExpanded(true); voice.start(); }}
          onPointerUp={() => voice.stop()}
          onPointerLeave={() => { if (voice.recording) voice.stop(); }}><Mic size={18}/></button>
        <button type="button" className="send" aria-label="发送" disabled={polishing || !hasText} onClick={send}><ArrowUp size={16}/></button>
      </div>
    </div>}

    {/* 底部输入栏：常驻，录音中隐藏 */}
    {!voice.recording && !expanded && <div className="sb-minput sb-minput-voice">
      <button type="button" className="plus" aria-label="更多"><Plus size={18}/></button>
      <input aria-label="输入内容" placeholder={placeholder === '说一句，或问点什么…' ? '发消息' : placeholder} value={text} autoFocus={autoFocus} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}/>
      {hasText
        ? <button className="send" type="button" aria-label="发送" onClick={send}><ArrowUp size={18}/></button>
        : <button type="button" aria-label="语音输入" className="sb-voice-btn"
            onPointerDown={e => { e.preventDefault(); voice.start(); }}
            onPointerUp={() => voice.stop()}
            onPointerLeave={() => { if (voice.recording) voice.stop(); }}><Mic size={18}/></button>}
    </div>}

    {voice.error && <p className="sb-voice-error" role="alert">{voice.error}</p>}
    {polishNote && !voice.error && <p className="sb-voice-note" role="status">{polishNote}</p>}
  </div>;
}

/**
 * 全站移动端标准对话框（默认即客户经营页那套 366×48），页面只需传 onSend。
 * 需要异形尺寸时再传 width / height / bottom / noNav。
 */
export function MobileInputBar(props: VoiceComposerProps) {
  return <VoiceComposer {...props}/>;
}
