import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronRight, CircleAlert, CornerDownRight, ExternalLink, Layers, FlaskConical, Loader2, Pencil, Plus, RefreshCw, Sparkles, Trash2, X } from 'lucide-react';
import type { FullTrialScope } from '../../../../../packages/contracts/tender';
import type { Applicability, ChecklistModule, ChecklistOp, CkItem, Dedupe, RiskLevel, Role, RoleDef, TrialBid, TrialBidOption, TrialReport, TrialRow } from './types';
import { APPLICABILITY, DEFAULT_ROLES, KIND_LABEL, LEVEL_LABEL, LEVEL_OPTIONS, OUTCOME_LABEL, roleText } from './types';
import { uid, type Source } from './data';
import { openTenderFile } from '../open-file';
import { MultiSelect, Select, type Option } from './Select';

export type TrialState = { status: 'none' | 'stale' | 'passed' | 'failed'; at?: string; hash?: string; noSample?: boolean };

// ---------- 小部件 ----------
export function Switch({ on, onChange, disabled }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return <label className="tp-switch" onClick={(e) => e.stopPropagation()}><input type="checkbox" checked={on} disabled={disabled} onChange={(e) => onChange(e.target.checked)} /><i /></label>;
}
/** 角色字典：由页面按当前清单提供，下拉选项都从这里取 */
export const RolesCtx = createContext<RoleDef[]>(DEFAULT_ROLES);
function useRoleOpts(extra: (Role | undefined)[]): Option<Role>[] {
  const roles = useContext(RolesCtx);
  const opts = roles.map((r) => ({ value: r.code, label: roleText(r.code, roles) }));
  // 已经选了但字典里没有的角色也要显示出来，不然看不到、删不掉
  for (const c of extra) if (c && !opts.some((o) => o.value === c)) opts.push({ value: c, label: `${c}（不在角色字典里）` });
  return opts;
}
/** 角色单选；给了 fallback 时第一项是「按模块默认」，值为空 */
export function RoleSelect({ value, onChange, fallback, disabled }: { value?: Role; onChange: (v?: Role) => void; fallback?: Role; disabled?: boolean }) {
  const ROLE_OPTS = useRoleOpts([value]);
  const opts = fallback !== undefined ? [{ value: '' as Role, label: `按模块默认（${fallback}）` }, ...ROLE_OPTS] : ROLE_OPTS;
  return <Select<Role> value={value || ''} options={opts} disabled={disabled} onChange={(v) => onChange(v || undefined)} />;
}
/** 角色多选：点标签上的 × 删除，点空白处打开下拉 */
export function MultiRole({ value, onChange, placeholder, disabled }: { value: Role[]; onChange: (v: Role[]) => void; placeholder?: string; disabled?: boolean }) {
  const ROLE_OPTS = useRoleOpts(value);
  return <MultiSelect<Role> value={value} options={ROLE_OPTS} disabled={disabled} placeholder={placeholder || '不需要'} onChange={onChange} />;
}
/** 适用项目类型：「全部」和具体类型互斥，清空等于全部 */
function ApplicabilitySelect({ value, onChange, disabled }: { value?: Applicability[]; onChange: (v?: Applicability[]) => void; disabled?: boolean }) {
  const cur: Applicability[] = value?.length ? value : ['全部'];
  return <MultiSelect<Applicability> value={cur} disabled={disabled} options={APPLICABILITY.map((a) => ({ value: a, label: a }))}
    onChange={(v) => {
      const added = v.find((x) => !cur.includes(x));
      const next = added === '全部' ? [] : v.filter((x) => x !== '全部');
      onChange(next.length ? next : undefined);
    }} />;
}
/** 去重归属的说明文字，标题旁的小标签和下拉共用 */
export type DedupeInfo = { related: number; primary?: { id: string; label: string } };
function DedupeTag({ d, info, onJump }: { d?: Dedupe; info: DedupeInfo; onJump: (id: string) => void }) {
  if (d?.role === 'primary') return <span className="rp-tag cl-dedupe" title={`同一条款命中「${d.topic || '本主题'}」下多个审查项时，只在这里生成确认项`}><Layers size={11} />主条目{d.topic ? ` · ${d.topic}` : ''}{info.related ? `（${info.related} 条也涉及）` : ''}</span>;
  if (d?.role === 'related' && info.primary) {
    const id = info.primary.id;
    return <button className="rp-tag cl-dedupe is-link" title="同一条款优先归到主条目，点击跳过去" onClick={(e) => { e.stopPropagation(); onJump(id); }}><CornerDownRight size={11} />也涉及 → {info.primary.label}</button>;
  }
  return null;
}
function DedupeField({ item, primaries, set, disabled }: { item: CkItem; primaries: { id: string; label: string }[]; set: (p: Partial<CkItem>) => void; disabled: boolean }) {
  const d = item.dedupe;
  const value = !d ? '' : d.role === 'primary' ? 'primary' : d.primaryItemId || '';
  const opts = [{ value: '', label: '不参与去重' }, { value: 'primary', label: '作为主条目' },
    ...primaries.filter((p) => p.id !== item.id).map((p) => ({ value: p.id, label: `也涉及 → ${p.label}` }))];
  return (
    <div className="cl-dedupe-field">
      <Select value={value} disabled={disabled} options={opts}
        onChange={(v) => set({ dedupe: !v ? undefined : v === 'primary' ? { role: 'primary', topic: d?.topic || item.name } : { role: 'related', primaryItemId: v } })} />
      {d?.role === 'primary' && <input className="cl-input" value={d.topic || ''} disabled={disabled} placeholder="主题，例如：性能担保" onChange={(e) => set({ dedupe: { ...d, topic: e.target.value } })} />}
    </div>
  );
}
/** 标签式输入：回车或失焦添加，× 删除；editable 时点标签可以就地改 */
export function TagInput({ value, onChange, addLabel, editable, disabled }: { value: string[]; onChange: (v: string[]) => void; addLabel: string; editable?: boolean; disabled?: boolean }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const commitNew = () => { const t = (draft || '').trim(); if (t && !value.includes(t)) onChange([...value, t]); setDraft(null); };
  return (
    <div className="cl-tags">
      {value.map((t, k) => editing === k ? (
        <input key={k} autoFocus className="cl-tag-edit" defaultValue={t}
          onBlur={(e) => { const v = e.target.value.trim(); onChange(v ? value.map((x, j) => (j === k ? v : x)) : value.filter((_, j) => j !== k)); setEditing(null); }}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setEditing(null); }} />
      ) : (
        <span key={k} className={'cl-tag' + (editable && !disabled ? ' is-editable' : '')} onClick={() => editable && !disabled && setEditing(k)} title={editable ? '点击修改' : undefined}>
          {t}{!disabled && <button className="cl-x" onClick={(e) => { e.stopPropagation(); onChange(value.filter((_, j) => j !== k)); }}><X size={10} /></button>}
        </span>
      ))}
      {!disabled && (draft === null
        ? <button className="cl-tag-add" onClick={() => setDraft('')}><Plus size={11} />{addLabel}</button>
        : <input autoFocus className="cl-tag-edit" value={draft} placeholder="输入后回车" onChange={(e) => setDraft(e.target.value)} onBlur={commitNew}
            onKeyDown={(e) => { if (e.key === 'Enter') { commitNew(); setDraft(''); } if (e.key === 'Escape') setDraft(null); }} />)}
    </div>
  );
}
function AutoText({ value, onChange, placeholder, disabled }: { value: string; onChange: (v: string) => void; placeholder?: string; disabled?: boolean }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { const t = ref.current; if (t) { t.style.height = 'auto'; t.style.height = `${t.scrollHeight + 2}px`; } }, [value]);
  return <textarea ref={ref} className="cl-input cl-textarea" rows={2} value={value} placeholder={placeholder} disabled={disabled} onChange={(e) => onChange(e.target.value)} />;
}
const levelClass = (l: string) => (l === 'veto' || l === 'high' ? 'is-red' : l === 'medium' ? 'is-orange' : l === 'low' ? 'is-green' : 'is-gray');
export const LevelTag = ({ level }: { level: string }) => <span className={`rp-tag ${levelClass(level)}`}>{(OUTCOME_LABEL as Record<string, string>)[level] || level}</span>;
function Section({ n, title, hint, action, children }: { n: number; title: string; hint: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="cl-sec2">
      <header><span className="cl-no">{n}</span><b>{title}</b><small>{hint}</small><span className="rp-grow" />{action}</header>
      {children}
    </section>
  );
}

// ---------- 红线表 ----------
function RedLines({ item, set, disabled }: { item: CkItem; set: (p: Partial<CkItem>) => void; disabled?: boolean }) {
  const upd = (id: string, p: { text?: string; level?: RiskLevel }) => set({ redLines: item.redLines.map((r) => (r.id === id ? { ...r, ...p } : r)) });
  return (
    <div className="cl-table">
      <div className="cl-tr cl-th"><span className="cl-grow">什么情况算风险</span><span style={{ width: 132 }}>风险等级</span><span style={{ width: 16 }} /></div>
      {item.redLines.map((r) => (
        <div key={r.id} className="cl-tr">
          <input className="cl-input cl-grow" value={r.text} disabled={disabled} placeholder="例如：质保超过 15 年" onChange={(e) => upd(r.id, { text: e.target.value })} />
          <Select<RiskLevel> style={{ width: 132 }} value={r.level} disabled={disabled} onChange={(v) => upd(r.id, { level: v })}
            options={(r.level === 'veto' ? (['veto', ...LEVEL_OPTIONS] as RiskLevel[]) : LEVEL_OPTIONS).map((l) => ({ value: l, label: LEVEL_LABEL[l], render: <LevelTag level={l} /> }))} />
          {!disabled ? <button className="rp-icon" title="删除" onClick={() => set({ redLines: item.redLines.filter((x) => x.id !== r.id) })}><Trash2 size={13} /></button> : <span style={{ width: 16 }} />}
        </div>
      ))}
      {!disabled && <button className="cl-tr cl-add-row" onClick={() => set({ redLines: [...item.redLines, { id: uid('rl'), text: '', level: 'high' }] })}><Plus size={12} />添加红线</button>}
    </div>
  );
}

// ---------- 试跑 ----------
export function TrialPicker({ source, onCancel, onStart, full }: {
  source: Source; onCancel: () => void; onStart: (ids: string[], scope: FullTrialScope) => void | Promise<void>;
  full?: { needed: number; all: number; batchSize: number; modelEnabled: boolean };
}) {
  const [bids, setBids] = useState<TrialBidOption[] | null>(null);
  const [err, setErr] = useState('');
  const [pick, setPick] = useState<string[]>([]);
  const [scope, setScope] = useState<FullTrialScope>('needed');
  const [busy, setBusy] = useState(false);
  const calls = full?.modelEnabled ? bids?.filter((b) => pick.includes(b.bidId))
    .reduce((n, b) => n + Math.ceil((b.estimatedCandidates ?? full.batchSize) / full.batchSize), 0) ?? 0 : 0;
  async function start() {
    setErr(''); setBusy(true);
    try { await onStart(pick, scope); }
    catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  }
  useEffect(() => { source.trialBids().then((b) => { setBids(b); setPick(b.slice(0, 3).map((x) => x.bidId)); }).catch((e) => setErr(e.message)); }, []);
  const toggle = (id: string) => setPick((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length >= 5 ? p : [...p, id]));
  return (
    <div className="cl-modal-mask" onClick={busy ? undefined : onCancel}>
      <div className="cl-modal" onClick={(e) => e.stopPropagation()}>
        <header><b>{full ? '全量试跑 · 选择历史投标' : '选择用来试跑的历史投标'}</b><button className="rp-icon" disabled={busy} onClick={onCancel}><X size={14} /></button></header>
        <p className="rp-hint">只列出标书拆解已通过 BSPD 审核的投标，它们的拆解结果就是标准答案。最多选 5 个。{full && '建议选择 2 到 5 份。'}</p>
        {err && <p className="rp-msg is-red">{err}</p>}
        {!bids && !err && <p className="rp-hint">正在读取…</p>}
        {bids && !bids.length && <p className="rp-hint">还没有通过 BSPD 审核的投标，暂时没有标准答案可以对比。</p>}
        <div className="cl-pick-list">
          {bids?.map((b) => (
            <label key={b.bidId} className="cl-pick">
              <input type="checkbox" checked={pick.includes(b.bidId)} onChange={() => toggle(b.bidId)} />
              <span className="cl-grow">{b.name}</span><small>{b.approvedAt.slice(0, 10)} 审核通过</small>
            </label>
          ))}
        </div>
        {full && <fieldset className="cl-full-scope">
          <legend>范围</legend>
          <label><input type="radio" name="cl-full-scope" checked={scope === 'needed'} onChange={() => setScope('needed')} />只跑需要的（{full.needed} 条）</label>
          <label><input type="radio" name="cl-full-scope" checked={scope === 'all'} onChange={() => setScope('all')} />全部启用的（{full.all} 条）</label>
        </fieldset>}
        {full && pick.length > 0 && <p className="rp-hint">将用当前草稿解析 {pick.length} 份标书，约 {calls} 次模型调用，预计 {Math.max(1, Math.ceil(calls / 6))} 分钟。</p>}
        <footer><button className="rp-btn" onClick={onCancel} disabled={busy}>取消</button><button className="rp-btn primary" disabled={busy || !pick.length || (!!full && !full[scope])} onClick={() => void start()}>{busy ? <Loader2 className="spin" size={13} /> : <FlaskConical size={13} />}开始试跑</button></footer>
      </div>
    </div>
  );
}

function BidDetail({ bid, mode, onAnswer }: { bid: TrialBid; mode: TrialReport['mode']; onAnswer: (row: TrialRow, ok: boolean) => void }) {
  const [all, setAll] = useState(false);
  const [answered, setAnswered] = useState<Record<string, boolean>>({});
  const diffs = bid.rows.filter((r) => r.kind !== 'same');
  const rows = mode === 'label' || all ? [...diffs, ...bid.rows.filter((r) => r.kind === 'same')] : diffs;
  return (
    <div className="cl-bid-detail">
      <div className="cl-table">
        <div className="cl-tr cl-th">
          {mode === 'compare' && <span style={{ width: 52 }}>差异</span>}
          <span style={{ width: 250 }}>条款</span>
          {mode === 'compare' && <span style={{ width: 76 }}>历史结果</span>}
          <span style={{ width: 76 }}>这次结果</span>
          <span className="cl-grow">{mode === 'compare' ? '原因' : '判得对不对'}</span>
          <span style={{ width: 52 }} />
        </div>
        {rows.map((r) => (
          <div key={r.clauseKey} className="cl-tr">
            {mode === 'compare' && <span style={{ width: 52 }}><span className={`rp-tag ${r.kind === 'same' ? 'is-gray' : 'is-orange'}`}>{KIND_LABEL[r.kind]}</span></span>}
            <span style={{ width: 250 }} className="cl-clause"><b>{r.ref}</b>「{r.excerpt}」</span>
            {mode === 'compare' && <span style={{ width: 76 }}><LevelTag level={r.gold} /></span>}
            <span style={{ width: 76 }}><LevelTag level={r.now} /></span>
            <span className="cl-grow cl-reason">
              {mode === 'compare' ? r.reason || '' : answered[r.clauseKey] === undefined
                ? <><button className="rp-btn cl-xs" onClick={() => { setAnswered((a) => ({ ...a, [r.clauseKey]: true })); onAnswer(r, true); }}>对</button><button className="rp-btn cl-xs" onClick={() => { setAnswered((a) => ({ ...a, [r.clauseKey]: false })); onAnswer(r, false); }}>不对</button></>
                : <span className="rp-muted">已标为「{answered[r.clauseKey] ? '对' : '不对'}」</span>}
            </span>
            <span style={{ width: 52 }}>{r.fileId ? <button className="rp-link" onClick={() => void openTenderFile(bid.bidId, r.fileId, r.ref).catch(() => undefined)}>看原文<ExternalLink size={10} /></button> : null}</span>
          </div>
        ))}
        {mode === 'compare' && bid.counts.same > 0 && (
          <div className="cl-tr cl-foot">
            <span className="rp-muted">{all ? `共 ${bid.rows.length} 条试跑结果` : `默认只显示 ${diffs.length} 条差异，其余 ${bid.counts.same} 条和历史一致`}</span>
            <span className="rp-grow" />
            <button className="rp-link" onClick={() => setAll(!all)}>{all ? '只看差异' : `展开全部 ${bid.rows.length} 条试跑结果`}{all ? <ChevronDown size={11} style={{ transform: 'rotate(180deg)' }} /> : <ChevronDown size={11} />}</button>
          </div>
        )}
      </div>
    </div>
  );
}

function TrialResult({ report, onAdopt, onAnswer, preview }: { report: TrialReport; onAdopt: (ops: ChecklistOp[]) => void; onAnswer: (bidId: string, row: TrialRow, ok: boolean) => void; preview: boolean }) {
  const firstDiff = report.bids.find((b) => b.rows.some((r) => r.kind !== 'same'))?.bidId;
  const [open, setOpen] = useState<string | null>(firstDiff || null);
  const [adopted, setAdopted] = useState<string[]>([]);
  const n = (v: number) => <b className={v ? 'cl-warn' : ''}>{v}</b>;
  return (
    <div className="cl-trial">
      {preview && <p className="cl-demo">预览模式：后端还没升级，下面是示例数据，只用来看效果。</p>}
      {report.mode === 'label' && <p className="rp-hint">这是新增的审查项，历史投标里没有对应结论。请逐条看一下判得对不对，确认的结论以后就是这个审查项的标准答案。</p>}
      <div className="cl-table">
        <div className="cl-tr cl-th">
          <span style={{ width: 210 }}>历史投标</span>
          {report.mode === 'compare' ? <>{(['same', 'extra', 'missing', 'wrong'] as const).map((k) => <span key={k} style={{ width: 52 }}>{KIND_LABEL[k]}</span>)}</> : <span style={{ width: 120 }}>找到的条款</span>}
          <span className="cl-grow">小结</span>
        </div>
        {report.bids.map((b) => {
          const isOpen = open === b.bidId && b.rows.length > 0;
          const clean = !b.rows.length || b.rows.every((r) => r.kind === 'same');
          return (
            <React.Fragment key={b.bidId}>
              <button className="cl-tr cl-bid-row" onClick={() => setOpen(isOpen ? null : b.bidId)} disabled={!b.rows.length}>
                <span style={{ width: 210 }} className="cl-bid-name">{b.rows.length ? (isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />) : <span style={{ width: 12 }} />}<b>{b.name}</b></span>
                {report.mode === 'compare'
                  ? <><span style={{ width: 52 }}>{b.counts.same}</span><span style={{ width: 52 }}>{n(b.counts.extra)}</span><span style={{ width: 52 }}>{n(b.counts.missing)}</span><span style={{ width: 52 }}>{n(b.counts.wrong)}</span></>
                  : <span style={{ width: 120 }}>{b.rows.length} 条</span>}
                <span className={'cl-grow ' + (clean && b.rows.length ? 'cl-ok' : '')}>{b.summary}</span>
              </button>
              {isOpen && <BidDetail bid={b} mode={report.mode} onAnswer={(row, ok) => onAnswer(b.bidId, row, ok)} />}
            </React.Fragment>
          );
        })}
      </div>
      {report.blockers.length > 0 && <p className="rp-msg is-red"><CircleAlert size={12} /> {report.blockers.join('；')}</p>}
      {report.suggestions.length > 0 && (
        <div className="cl-suggest">
          <header><Sparkles size={13} /><b>AI 优化建议</b></header>
          {report.suggestions.map((s, k) => (
            <div key={s.id} className="cl-suggest-row">
              <span className="cl-grow">{k + 1}. {s.text}</span>
              {adopted.includes(s.id) ? <span className="rp-tag is-green">已采纳</span>
                : <button className="rp-btn cl-xs cl-ai" onClick={() => { setAdopted((a) => [...a, s.id]); onAdopt(s.ops); }}>采纳</button>}
            </div>
          ))}
          <small>采纳后自动改进配置，需要重新试跑</small>
        </div>
      )}
    </div>
  );
}

// ---------- 审查项卡片 ----------
export function ItemCard(props: {
  item: CkItem; modules: ChecklistModule[]; open: boolean; toggle: () => void; onChange: (i: CkItem) => void; onRemove: () => void;
  source: Source; canEdit: boolean; trial: TrialState; unverified?: string; focusTrial?: number; onTrialDone: (r: TrialReport) => void; onApplyOps: (ops: ChecklistOp[]) => void;
  /** 去重归属：本条的主条目 / 也涉及数量、可选的主条目、跳转 */
  dedupe: DedupeInfo; primaries: { id: string; label: string }[]; onJump: (id: string) => void;
}) {
  const { item, modules, open, toggle, onChange, source, canEdit, trial } = props;
  const mod = modules.find((m) => m.id === item.moduleId);
  const set = (p: Partial<CkItem>) => onChange({ ...item, ...p });
  const [editName, setEditName] = useState(false);
  const [picker, setPicker] = useState(false);
  const [running, setRunning] = useState<string | null>(null);
  const [report, setReport] = useState<TrialReport | null>(null);
  const [msg, setMsg] = useState('');
  const [regen, setRegen] = useState(false);
  const resultRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    let active = true;
    source.lastTrial(item.id).then((r) => { if (active) setReport(r); });
    return () => { active = false; };
  }, [source, open, item.id, trial.at, trial.hash]);
  useEffect(() => {
    if (props.focusTrial && open) resultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [props.focusTrial, open, report]);
  const unverified = props.unverified && <span className="rp-tag is-orange" title={props.unverified}>未验证</span>;
  const disabled = !canEdit;

  const status = trial.noSample ? <span className="rp-tag is-gray" title="这次选的标书没覆盖到这一条">无样本</span>
    : trial.status === 'passed' ? <span className="cl-status is-ok"><CheckCircle2 size={12} />已试跑 · {trial.at?.slice(5, 10)}</span>
    : trial.status === 'failed' ? <span className="cl-status is-bad"><CircleAlert size={12} />试跑没通过</span>
    : trial.status === 'stale' ? <span className="cl-status is-warn"><CircleAlert size={12} />有改动未试跑</span> : null;

  async function start(ids: string[]) {
    setPicker(false); setMsg(''); setRunning('正在试跑…');
    try { const r = await source.runTrial(item, ids, setRunning); setReport(r); props.onTrialDone(r); }
    catch (e) { setMsg((e as Error).message); } finally { setRunning(null); }
  }
  async function regenerate() {
    if (item.terms.length && !confirm('重新生成会替换现在全部检索词，确定吗？')) return;
    setRegen(true); setMsg('');
    try { set({ terms: await source.regenTerms(item, mod?.name || '') }); } catch (e) { setMsg((e as Error).message); } finally { setRegen(false); }
  }

  if (!open) return (
    <div id={'cl-item-' + item.id} className={'cl-item' + (item.enabled ? '' : ' off')} onClick={toggle}>
      <div className="cl-item-head">
        <ChevronRight size={14} />
        <b>{item.name}</b>
        {unverified}
        <DedupeTag d={item.dedupe} info={props.dedupe} onJump={props.onJump} />
        <span className="cl-sub">{item.ask}</span>
        <span className="rp-grow" />
        {!trial.noSample && status}
        {item.redLines.length > 0 && <span className="rp-tag is-gray">红线 {item.redLines.length}</span>}
        <span className="rp-tag is-dark">负责 {item.owner || mod?.defaults.owner}</span>
        <Switch on={item.enabled} disabled={disabled} onChange={(v) => set({ enabled: v })} />
      </div>
    </div>
  );

  return (
    <div id={'cl-item-' + item.id} className={'cl-item open' + (item.enabled ? '' : ' off')}>
      <div className="cl-item-head">
        <button className="rp-icon" onClick={toggle}><ChevronDown size={14} /></button>
        {editName && !disabled
          ? <input autoFocus className="cl-input cl-name" value={item.name} onChange={(e) => set({ name: e.target.value })} onBlur={() => setEditName(false)} onKeyDown={(e) => e.key === 'Enter' && setEditName(false)} />
          : <b className="cl-name-text" onClick={() => setEditName(true)}>{item.name || '未命名审查项'}</b>}
        {!disabled && !editName && <button className="rp-icon cl-pen" title="改名" onClick={() => setEditName(true)}><Pencil size={12} /></button>}
        {unverified}
        <DedupeTag d={item.dedupe} info={props.dedupe} onJump={props.onJump} />
        {item.redLines.length > 0 && <span className="rp-tag is-gray">红线 {item.redLines.length}</span>}
        <span className="rp-grow" />
        {status}
        {!disabled && <button className="rp-icon" title="删除审查项" onClick={() => confirm(`删除审查项「${item.name}」？发布前都可以从历史版本恢复。`) && props.onRemove()}><Trash2 size={13} /></button>}
        <Switch on={item.enabled} disabled={disabled} onChange={(v) => set({ enabled: v })} />
      </div>

      <Section n={1} title="审查内容" hint="告诉 AI 审什么、什么情况算风险">
        <div className="cl-fields">
          <label><small>模块</small>
            <Select value={item.moduleId} disabled={disabled} options={modules.map((m) => ({ value: m.id, label: m.name }))} onChange={(v) => set({ moduleId: v, subcategoryId: undefined })} /></label>
          <label><small>子类别</small>
            <Select value={item.subcategoryId || ''} disabled={disabled} options={[{ value: '', label: '未分子类别' }, ...(mod?.subcategories || []).map((s) => ({ value: s.id, label: s.name }))]} onChange={(v) => set({ subcategoryId: v || undefined })} /></label>
          <label><small>建议主责人</small><RoleSelect value={item.owner} fallback={mod?.defaults.owner} disabled={disabled} onChange={(v) => set({ owner: v })} /></label>
          <label><small>支持人</small><MultiRole value={item.supporters} disabled={disabled} placeholder={mod?.defaults.supporters.length ? `按模块默认（${mod.defaults.supporters.join('、')}）` : '不需要'} onChange={(v) => set({ supporters: v })} /></label>
          <label><small>适用项目类型</small><ApplicabilitySelect value={item.applicability} disabled={disabled} onChange={(v) => set({ applicability: v })} /></label>
          <label><small>去重归属</small><DedupeField item={item} primaries={props.primaries} set={set} disabled={disabled} /></label>
        </div>
        <div className="cl-field"><small>要审什么</small><AutoText value={item.ask} disabled={disabled} placeholder="这个审查项要看哪些条款、关注什么" onChange={(v) => set({ ask: v })} /></div>
        <div className="cl-field"><small>典型所需应答</small><div className="cl-input cl-tagbox"><TagInput value={item.typicalResponses} disabled={disabled} addLabel="添加" onChange={(v) => set({ typicalResponses: v })} /></div></div>
        <div className="cl-field"><small>红线</small><RedLines item={item} set={set} disabled={disabled} /></div>
      </Section>

      <Section n={2} title="检索词" hint="条款命中任一个就送 AI 细判，点词可改"
        action={!disabled && <button className="rp-btn cl-sm" disabled={regen} onClick={regenerate}>{regen ? <Loader2 size={12} className="spin" /> : <RefreshCw size={12} />}重新生成</button>}>
        <TagInput value={item.terms} editable disabled={disabled} addLabel="加词" onChange={(v) => set({ terms: v })} />
      </Section>

      <div ref={resultRef}><Section n={3} title="试跑结果" hint={report ? `和历史拆解结果对比 · ${report.bids.length} 个已审核投标 · ${new Date(report.at).toLocaleString('zh-CN', { hour12: false }).slice(0, 16)}` : '用已审核的历史投标当标准答案，看这个审查项判得对不对'}
        action={canEdit && <button className="rp-btn cl-sm" disabled={!!running} onClick={() => setPicker(true)}>{running ? <Loader2 size={12} className="spin" /> : <FlaskConical size={12} />}试跑</button>}>
        {running && <p className="rp-hint"><Loader2 size={12} className="spin" /> {running}</p>}
        {msg && <p className="rp-msg is-red">{msg}</p>}
        {!running && !report && <p className="rp-hint">还没有试跑过。改完审查内容或检索词后点「试跑」，发布前每个改过的审查项都要试跑。</p>}
        {!running && report && (
          <>
            {trial.status === 'stale' && <p className="rp-msg cl-warn">这是改动前的试跑结果，审查项改过了，请重新试跑。</p>}
            {report.noSample && <p className="rp-hint">无样本 · 这次选的标书没覆盖到这一条</p>}
            <TrialResult key={report.at} report={report} preview={source.mode === 'preview'} onAdopt={props.onApplyOps}
              onAnswer={(bidId, row, ok) => void source.answer(item.id, bidId, row.clauseKey, ok).catch((e) => setMsg(e.message))} />
          </>
        )}
      </Section></div>
      {picker && <TrialPicker source={source} onCancel={() => setPicker(false)} onStart={(ids) => void start(ids)} />}
    </div>
  );
}
