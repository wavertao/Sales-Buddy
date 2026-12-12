import React, { useEffect, useMemo, useState, createContext, useContext } from 'react';
import { Check, ChevronDown, ChevronRight, ChevronUp, Columns2, ExternalLink, List, ListFilter, Lock, Plus, Search, X } from "lucide-react";
import type { DecompItem, ManualRequirement, NaReason, RequirementValidity, RiskLevel, Strength, TenderCategory, TenderParseResult } from "../../../../packages/contracts/tender";
import { COMPLIANCE_LABEL, effectiveRisk, isDeviation, RISK_CRITERIA, NA_REASON_LABEL, PROGRESS_LABEL, VALIDITY_LABEL, validityOf } from "../../../../packages/contracts/tender";
import { catLabel, categoryCatalog, categoryOptions, clauseLocation, clauseTags, learnCategoryLabel, LEGACY_HINT, STRENGTH_LABEL, type ReviewFn } from "./TenderResult";
import "./tender-breakdown.css";

/**
 * 标书拆解 · 拆标分解表：交付物 → 客户需求。
 * 每条需求两件事：有效性（BSPD 拆解时直接判定，拆完即分发，不再单独审核）和能否达成（执行阶段，交付物主责在待办里填）。
 * 交付物按客户要求的递交物划分（见 codex-handoff/015），一个交付物下的需求可以跨类别，所以「所属交付物」列出全部交付物。
 * 原文只读；人可改的是「整理后的要求」。交付物下可人工新增需求，出处必填。
 * 两种视图共用一条工具栏：列表下拉（交付物 → 需求 → 详情）；左右清单（左需求清单，右详情）。
 */
export type WorkItem = {
  id: string; title: string; category: string; sourceClause: string; assigneeRole: string; ownerReason?: string; reviewerRole?: string; end: string; status: string;
  requirementIds?: string[]; requirementCount?: number; mandatoryCount?: number; riskCount?: number; reviewCount?: number;
  openTodo?: () => void; side?: string; stage?: string;
  /** 016：负责人提交的整体评估（悬停显示） */
  assessmentNote?: string;
  amended?: boolean; deliverable?: string; grouping?: 'model' | 'fallback'; tenderKey?: string;
};
export type BreakdownMode = 'list' | 'split';
/** 人工新增一条需求；不传时不显示「新增需求」 */
export type AddRequirementFn = (body: ManualRequirement) => Promise<void>;
/** 「其他 X 要求」和兜底分组排在本类最后 */
const tailOf = (w: WorkItem) => (w.grouping === 'fallback' || /^其他.+要求$/.test(w.title) ? 1 : 0);
/** 交付物名称：模型归纳的交付物优先，没有时用工作项标题 */
export const deliverableName = (w: WorkItem) => w.deliverable?.trim() || w.title;

const STATUS: Record<string, string> = { pending: '待开始', in_progress: '进行中', done: '已完成', blocked: '阻塞' };
const strong = (s?: Strength) => s === 'mandatory' || s === 'prohibited';
const sourceLabel = (it: DecompItem) => (it.manual ? '人工新增' : it.source === 'human' ? '人工' : it.source === 'rule' ? '规则' : 'AI');
const where = (it: DecompItem) => `${it.fileName.replace(/\.[^.]+$/, '').slice(0, 28)} · ${it.location || 'p' + it.page}`;
/** 需求的一句话：整理后的要求 → 模型中文要点 → 标题 */
export const reqText = (it: DecompItem) => it.refined?.trim() || it.summary || it.title;
const hasDeviation = (it: DecompItem) => isDeviation(it.compliance) || it.compliance === 'clarify';

/** 基准风险：后端 014 的 riskBase；旧数据没有时取风险词和红线里最高的一档（强制 / 否决类按高） */
export const baseRiskOf = (it: DecompItem): RiskLevel | 'none' => it.riskBase
  || (it.strength === 'prohibited' ? 'veto' : it.risks.some((r) => r.severity === 'high') || strong(it.strength) ? 'high' : it.risks.some((r) => r.severity === 'medium') ? 'medium' : it.risks.length ? 'low' : 'none');
/** 最终风险：后端算好的 riskLevel 优先，没有就按能否达成现算 */
export const riskOf = (it: DecompItem): RiskLevel | 'none' => it.riskLevel || effectiveRisk(baseRiskOf(it), it.compliance);
const RISK_NAME: Record<RiskLevel | 'none', string> = { veto: '否决', high: '高', medium: '中', low: '低', none: '无' };
const criteriaText = (it: DecompItem) => (['veto', 'high', 'medium', 'low'] as const).map((l) => RISK_NAME[l] + '：' + RISK_CRITERIA[l]).join('\n')
  + '\n\nAI 只判影响；能否达成填完后：满足降一档，不满足至少高，其余不变。'
  + (riskOf(it) !== baseRiskOf(it) ? `\n本条：${it.riskAdjust || `AI 判${RISK_NAME[baseRiskOf(it)]} → 按「${COMPLIANCE_LABEL[it.compliance || 'pending']}」调整为${RISK_NAME[riskOf(it)]}`}` : '');
export function RiskChip({ it }: { it: DecompItem }) {
  const l = riskOf(it);
  return <span className={'tb-chip is-i-' + l} title={criteriaText(it)}>{RISK_NAME[l]}</span>;
}

/** 表头：上面是列名，下面一行灰色小字说明这一列是什么 */
const Th = ({ label, hint, w }: { label: string; hint: string; w?: number }) => (
  <div className="tb-th" style={w ? { width: w, flex: 'none' } : undefined}><b>{label}</b><small>{hint}</small></div>
);

function TodoLink({work}: {work: WorkItem}) {
  return <button type="button" className={'breakdown-state todo-state-link'+(work.status==='有风险'?' is-risk':'')} data-status={work.status} onClick={work.openTodo}
    title={work.assessmentNote} aria-label={deliverableName(work)+'，'+work.status}>{work.status}</button>;
}

function Dot({ label }: { label: string }) {
  return <span className="tb-dot"><i />{label}</span>;
}
export function ValidityChip({ v }: { v: RequirementValidity }) {
  return <span className={'tb-chip is-v-' + v}>{VALIDITY_LABEL[v]}</span>;
}
export function ComplianceChip({ it }: { it: Pick<DecompItem, 'compliance'> }) {
  const c = it.compliance || 'pending';
  return <span className={'tb-chip is-c-' + c}>{COMPLIANCE_LABEL[c]}</span>;
}

/**
 * 审查结论：覆盖率、高风险、未关闭事项，加一个建议结论（可推进 / 有条件推进 / 暂停升级）。
 * 结论是前端按当前数据算的建议，由 BSPD 或技术负责人最终拍板；有条件推进不等于可以对未验证指标做正式承诺。
 */
export function reviewSummary(all: DecompItem[]) {
  const valid = all.filter((i) => validityOf(i) === 'valid');
  const judged = valid.filter((i) => i.compliance && i.compliance !== 'pending');
  const open = valid.filter((i) => i.reviewProgress !== 'closed' && (!i.compliance || ['pending', 'unverified', 'clarify'].includes(i.compliance)));
  const highRisk = valid.filter((i) => ['veto', 'high'].includes(riskOf(i) as string) && i.reviewProgress !== 'closed' && i.compliance !== 'comply');
  const stop = valid.filter((i) => i.compliance === 'not_comply' && baseRiskOf(i) === 'veto');
  const dev = valid.filter((i) => isDeviation(i.compliance));
  const verdict: 'go' | 'cond' | 'stop' = stop.length ? 'stop' : open.length || highRisk.length || dev.length || judged.length < valid.length ? 'cond' : 'go';
  return { valid, judged, open, highRisk, stop, dev, verdict };
}
const VERDICT_LABEL = { go: '可推进', cond: '有条件推进', stop: '暂停升级' } as const;
function ReviewSummary({ all, onPick }: { all: DecompItem[]; onPick: (id: string) => void }) {
  const [more, setMore] = useState(false);
  const r = reviewSummary(all);
  if (!r.valid.length) return null;
  const pct = Math.round((r.judged.length / r.valid.length) * 100);
  const list = (title: string, xs: DecompItem[]) => xs.length > 0 && (
    <li key={title}><b>{title} {xs.length}</b>{xs.slice(0, 5).map((i) => <button type="button" key={i.id} onClick={() => onPick(i.id)}>{i.id.slice(1)}</button>)}{xs.length > 5 && ' …'}</li>);
  return (
    <div className="tb-summary">
      <header>
        <b>审查结论</b><span className={'tb-verdict is-' + r.verdict}>建议：{VERDICT_LABEL[r.verdict]}</span>
        <small className="tb-muted">按当前数据算出的建议，供 BSPD 和技术负责人参考</small>
        <span className="tb-grow" /><button type="button" className="tb-btn" onClick={() => setMore(!more)}>{more ? '收起明细' : '看明细'}</button>
      </header>
      <div className="tb-summary-stats">
        <span><b>{pct}%</b>覆盖率（{r.judged.length}/{r.valid.length} 条有效需求已判）</span>
        <span><b className={r.highRisk.length ? 'is-red' : ''}>{r.highRisk.length}</b>高风险未消除</span>
        <span><b className={r.open.length ? 'is-orange' : ''}>{r.open.length}</b>待关闭（待评估 / 待验证 / 需澄清）</span>
        <span><b>{r.dev.length}</b>偏差（含有条件满足）</span>
      </div>
      {more && <ul>{list('高风险', r.highRisk)}{list('待关闭', r.open)}{list('偏差', r.dev)}{r.verdict === 'go' && <li>没有待处理事项。</li>}</ul>}
    </div>
  );
}

/** 审查项名称：解析结果带审查项快照，Breakdown 渲染时注入 */
let ITEM_NAMES = new Map<string, string>();
const reviewItemName = (id: string) => ITEM_NAMES.get(id) || '';

/** 从原文加词：主管 / 管理员在原文里选中一段，直接加成规则关键词（发布新规则版本，下次解析生效） */
export type WordKind = 'prohibited' | 'mandatory' | 'required' | 'risk';
export type AddWordFn = (kind: WordKind, word: string) => Promise<void>;
const AddWord = createContext<AddWordFn | undefined>(undefined);
/** 只读时的原因，显示在详情里，免得按钮灰着却不知道为什么 */
const ReadOnlyReason = createContext<string | undefined>(undefined);

/** 原文（只读）：模型引用的依据句加左侧黄条，前后文淡显；对不上就整段显示 */
function Source({ it }: { it: DecompItem }) {
  const addWord = useContext(AddWord);
  const [pick, setPick] = useState('');
  useEffect(() => setPick(''), [it.id]);
  const onUp = () => { if (!addWord) return; const s = (window.getSelection()?.toString() || '').replace(/\s+/g, ' ').trim(); setPick(s.length >= 2 && s.length <= 60 ? s : ''); };
  const add = (k: WordKind) => { void addWord?.(k, pick); setPick(''); window.getSelection()?.removeAllRanges(); };
  const bar = addWord && pick && (
    <div className="tb-pick"><span>把「<b>{pick}</b>」加为</span>
      <button type="button" className="is-red" onClick={() => add('prohibited')}>否决词</button><button type="button" onClick={() => add('mandatory')}>强制词</button>
      <button type="button" onClick={() => add('required')}>一般要求词</button><button type="button" className="is-orange" onClick={() => add('risk')}>风险词</button>
      <button type="button" className="tb-pick-x" onClick={() => setPick('')} aria-label="取消"><X size={12} /></button></div>
  );
  const at = it.quote ? it.text.toLowerCase().indexOf(it.quote.toLowerCase()) : -1;
  if (at < 0) return <div className="tb-src" onMouseUp={onUp}><p className="is-quote">{it.text}</p>{bar}</div>;
  const before = it.text.slice(0, at).trim(), hit = it.text.slice(at, at + it.quote!.length), after = it.text.slice(at + it.quote!.length).trim();
  return (
    <div className="tb-src" onMouseUp={onUp}>
      {before && <p>{before}</p>}
      <p className="is-quote">{hit}</p>
      {after && <p>{after}</p>}
      {bar}
    </div>
  );
}

/** 能否达成：拆解阶段只读，执行阶段由交付物主责在待办里填 */
function ComplianceView({ it }: { it: DecompItem }) {
  return (
    <div className="tb-comply">
      <div className="tb-comply-head"><span>能否达成</span><ComplianceChip it={it} /></div>
      {it.reviewProgress && <small>审查进度：<span className={'tb-chip is-p-' + it.reviewProgress}>{PROGRESS_LABEL[it.reviewProgress]}</span></small>}
      <small>风险：<RiskChip it={it} />{riskOf(it) !== baseRiskOf(it) && <> （AI 判{RISK_NAME[baseRiskOf(it)]}）</>}</small>
      {it.basis && <p><b>验证依据</b>{it.basis}</p>}
      {it.deviation && <p><b>{it.compliance === 'conditional' ? '前提' : '偏差说明'}</b>{it.deviation}</p>}
      {it.clarification && <p><b>澄清问题</b>{it.clarification}</p>}
      {it.complianceBy && <small>{it.complianceBy}{it.complianceAt ? ' · ' + it.complianceAt.slice(5, 16).replace('T', ' ') : ''}</small>}
      {!it.compliance || it.compliance === 'pending' ? <small>执行阶段由交付物主责在待办里逐条填写</small> : null}
    </div>
  );
}

/**
 * 需求详情：左原文（只读）+ 整理后的要求，右有效性确认。
 * 类别、强度这类改判字段收在「更多」里，改了再保存即为改判，会记入改进库。
 */
export function ClauseDetail({ it, workItems, current, onReview, onDone, layout }: {
  it: DecompItem; workItems: WorkItem[]; current?: WorkItem; onReview?: ReviewFn; onDone?: () => void; layout: 'inline' | 'panel';
}) {
  const v0 = validityOf(it);
  const [validity, setValidity] = useState<RequirementValidity>(v0);
  const [naReason, setNaReason] = useState<NaReason>(it.naReason || 'not_requirement');
  const [refined, setRefined] = useState(it.refined || '');
  const [category, setCategory] = useState<TenderCategory>(it.category);
  const [strength, setStrength] = useState<Strength | ''>(it.strength || '');
  const [wi, setWi] = useState(current?.tenderKey || '');
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setValidity(validityOf(it)); setNaReason(it.naReason || 'not_requirement'); setRefined(it.refined || '');
    setCategory(it.category); setStrength(it.strength || ''); setWi(current?.tenderKey || ''); setMore(false);
  }, [it.id, it.category, it.strength, it.validity, it.refined, current?.tenderKey]);
  const ro = !onReview;
  const roReason = useContext(ReadOnlyReason);
  const roNote = ro && roReason ? <div className="tb-ro-note"><Lock size={12} />{roReason}</div> : null;
  const save = async () => {
    if (!onReview || !it.clauseKey) return;
    const na = validity === 'na';
    setBusy(true);
    try {
      await onReview(it.clauseKey, {
        validity, naReason: na ? naReason : undefined, refined: refined.trim() !== (it.refined || '') ? refined.trim() : undefined,
        // 兼容旧接口：不是要求 = 排除，业主 / 其他承包商 = 归他方，其余不适用记 applicable=false
        isRequirement: !(na && naReason === 'not_requirement'),
        party: na && naReason === 'owner' ? 'owner' : na && naReason === 'other_contractor' ? 'other' : undefined,
        applicable: na ? false : undefined,
        category, strength: strength || undefined,
        workItemKey: wi !== current?.tenderKey && targets.some(target => target.tenderKey === wi) ? wi : undefined,
      });
      onDone?.();
    } finally { setBusy(false); }
  };
  // 客户递交物可以跨类别，历史拆解条目只能归入同类别。
  const targets = workItems.filter((w) => w.tenderKey && (
    w.tenderKey.startsWith('cust|') || w.category === catLabel(null, category) || (category === it.category && w.tenderKey === current?.tenderKey)
  ));
  const targetKey = targets.some(target => target.tenderKey === wi) ? wi : '';
  const targetGroups = [...new Set(targets.map((w) => w.category))].map((c) => [c, targets.filter((w) => w.category === c)] as const);
  const tags = [...(it.manual ? ['人工新增'] : []), ...(it.refined ? ['人工整理'] : []), ...clauseTags(it)].map((tag) => <span className="tb-src-tag is-purple" key={tag}>{tag}</span>);
  const why = v0 === 'tbc' && it.reviewReasons?.length ? <div className="tb-why"><Dot label={it.reviewReasons.join('；')} /></div> : null;
  const evidence = it.evidence && <p className="tb-reason"><span>依据</span>{it.evidence}</p>;
  const reason = it.reason && <p className="tb-reason"><span>{it.source === 'human' ? '复核说明' : '模型理由'}</span>{it.reason}</p>;
  const itemName = it.reviewItem ? reviewItemName(it.reviewItem) : '';
  const checks = (itemName || it.checks?.length) ? (
    <div className="tb-checks">
      {itemName && <div><span className="tb-src-tag is-purple">审查项</span>{itemName}</div>}
      {it.checks?.map((c, i) => <div key={i} className={c.hit ? 'is-hit' : ''}><span className="tb-src-tag is-green">程序</span>{c.detail}</div>)}
    </div>
  ) : null;

  const original = (
    <>
      <div className="tb-meta tb-ro"><Lock size={11} />原文只读 · {it.fileName} · {clauseLocation(it)}</div>
      <Source it={it} />
    </>
  );
  const refinedBox = (
    <label className="tb-refined">
      <span>整理后的要求{it.refinedBy ? <em>{it.refinedBy} 整理</em> : <em>默认用 AI 中文要点，可改</em>}</span>
      <textarea disabled={ro} rows={3} value={refined} placeholder={it.summary || it.title} onChange={(e) => setRefined(e.target.value)} maxLength={1000} />
    </label>
  );
  const validityBox = (
    <div className="tb-confirm">
      <span className="tb-confirm-label">有效性<em>拆解时判定</em></span>
      <div className="tb-radio">
        {(['valid', 'na', 'tbc'] as RequirementValidity[]).map((k) => (
          <button type="button" key={k} disabled={ro} className={'is-v-' + k + (validity === k ? ' on' : '')} onClick={() => setValidity(k)}>{VALIDITY_LABEL[k]}</button>
        ))}
      </div>
      {validity === 'na' && (
        <select disabled={ro} value={naReason} onChange={(e) => setNaReason(e.target.value as NaReason)} aria-label="不适用原因">
          {Object.entries(NA_REASON_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
      )}
      {validity === 'na' && <small className="tb-muted">保存后移到「已排除」，需要时可以捞回</small>}
    </div>
  );
  const fields = (
    <div className="tb-fields">
      <label><span>所属交付物</span>
        <select disabled={ro} value={targetKey} onChange={(e) => setWi(e.target.value)}>{!targetKey && <option value="">按类别自动归纳</option>}{targetGroups.map(([c, ws]) => <optgroup key={c} label={c}>{ws.map((w) => <option key={w.id} value={w.tenderKey}>{deliverableName(w)}</option>)}</optgroup>)}</select></label>
      {more && <>
        <label><span>类别{it.ruleCategory && it.source !== 'rule' && <em>规则：{catLabel(null, it.ruleCategory)}</em>}</span>
          <select disabled={ro} value={category} onChange={(e) => setCategory(e.target.value as TenderCategory)}>{categoryOptions(null, category).map((c) => <option key={c.key} value={c.key}>{c.label}{c.legacy ? '（旧类别）' : ''}</option>)}</select></label>
        <label><span>强度{it.source !== 'rule' && <em>规则：{it.ruleStrength ? STRENGTH_LABEL[it.ruleStrength] : '无'}</em>}</span>
          <select disabled={ro} value={strength} onChange={(e) => setStrength(e.target.value as Strength | '')}><option value="">无强度</option>{Object.entries(STRENGTH_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
      </>}
      <button type="button" className="tb-linkbtn tb-more" onClick={() => setMore(!more)}>{more ? '收起' : '更多：类别、强度'}</button>
    </div>
  );
  const actions = !ro && (
    <div className="tb-actions">
      <button type="button" className="tb-btn primary" disabled={busy} onClick={() => void save()}><Check size={13} />{layout === 'panel' ? '保存，下一条' : '保存'}</button>
      {layout === 'inline' && <span className="tb-hint">改了类别或强度即为改判，会记入改进库</span>}
    </div>
  );

  if (layout === 'inline') {
    return (
      <div className="tb-inline">
        <div className="tb-inline-src">{original}{refinedBox}{evidence}{reason}</div>
        <div className="tb-inline-judge">{roNote}{tags.length > 0 && <div>{tags}</div>}{why}{validityBox}<ComplianceView it={it} />{checks}{fields}{actions}</div>
      </div>
    );
  }
  return (
    <>
      <div className="tb-panel-body">
        <section><h5>原文<span className="tb-meta"><Lock size={11} /> 只读 · {it.fileName} · {clauseLocation(it)}</span></h5><Source it={it} /></section>
        <section>{refinedBox}</section>
        <section><h5>确认<span className="tb-meta">{sourceLabel(it)}{it.confidence !== undefined ? ` · 置信度 ${it.confidence}` : ''}</span></h5>
          {roNote}{tags.length > 0 && <div>{tags}</div>}{why}<div className="tb-confirm-row">{validityBox}<ComplianceView it={it} /></div>{evidence}{checks}{fields}{reason}</section>
      </div>
      {actions && <div className="tb-panel-foot">{actions}<span className="tb-hint">改了类别或强度即为改判，会记入改进库</span></div>}
    </>
  );
}

/** 人工新增需求：出处（文件、页码）和要求内容必填 */
function AddRequirement({ w, files, onAdd, onClose }: { w: WorkItem; files: string[]; onAdd: AddRequirementFn; onClose: () => void }) {
  const [fileName, setFileName] = useState(files[0] || '');
  const [page, setPage] = useState('');
  const [section, setSection] = useState('');
  const [text, setText] = useState('');
  const [refined, setRefined] = useState('');
  const [busy, setBusy] = useState(false);
  const ok = !!fileName.trim() && Number(page) > 0 && !!text.trim();
  const submit = async () => {
    if (!ok || !w.tenderKey) return;
    setBusy(true);
    try { await onAdd({ workItemKey: w.tenderKey, fileName: fileName.trim(), page: Number(page), section: section.trim() || undefined, text: text.trim(), refined: refined.trim() || undefined }); onClose(); }
    finally { setBusy(false); }
  };
  return (
    <div className="tb-addreq">
      <b>新增需求 · {deliverableName(w)}</b>
      <div className="tb-addreq-row">
        <label><span>出处文件 *</span>
          <input list="tb-files" value={fileName} onChange={(e) => setFileName(e.target.value)} placeholder="选择或填写文件名" />
          <datalist id="tb-files">{files.map((f) => <option key={f} value={f} />)}</datalist></label>
        <label className="is-narrow"><span>页码 *</span><input type="number" min={1} value={page} onChange={(e) => setPage(e.target.value)} /></label>
        <label><span>章节 / 条款号</span><input value={section} onChange={(e) => setSection(e.target.value)} placeholder="如 5.3.2" /></label>
      </div>
      <label><span>原文 *</span><textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="照招标文件原样粘贴" maxLength={4000} /></label>
      <label><span>整理后的要求</span><textarea rows={2} value={refined} onChange={(e) => setRefined(e.target.value)} placeholder="可选，用自己的话写清要做什么" maxLength={1000} /></label>
      <div className="tb-actions">
        <button type="button" className="tb-btn primary" disabled={!ok || busy} onClick={() => void submit()}><Check size={13} />添加</button>
        <button type="button" className="tb-btn" onClick={onClose}>取消</button>
        {!ok && <span className="tb-muted">出处文件、页码、原文必填</span>}
      </div>
    </div>
  );
}

export function TenderBreakdown(props: { result: TenderParseResult; items: WorkItem[]; onReview?: ReviewFn; onAddRequirement?: AddRequirementFn; excludedCount: number; onAddWord?: AddWordFn; unparsed?: React.ReactNode; readOnlyReason?: string }) {
  ITEM_NAMES = new Map((props.result.reviewItems || []).map((i) => [i.id, i.name]));
  // 工作项上记的是模块名称，解析结果里记的是模块编号：用 tenderKey 对上，记下编号 → 名称
  const byKey = new Map(props.items.filter((w) => w.tenderKey).map((w) => [w.tenderKey!, w.category]));
  for (const w of props.result.workItems || []) { const label = byKey.get(w.key); if (label) learnCategoryLabel(w.category, label); }
  return <ReadOnlyReason.Provider value={props.onReview ? undefined : props.readOnlyReason}><AddWord.Provider value={props.onAddWord}><Breakdown {...props} /></AddWord.Provider></ReadOnlyReason.Provider>;
}
type Flags = { tbc: boolean; strong: boolean; deviation: boolean; risk: boolean; high: boolean; unverified: boolean };
const isHigh = (it: DecompItem) => ['veto', 'high'].includes(riskOf(it) as string) && it.reviewProgress !== 'closed';
function Breakdown({ result, items, onReview, onAddRequirement, excludedCount, unparsed }: {
  result: TenderParseResult; items: WorkItem[]; onReview?: ReviewFn; onAddRequirement?: AddRequirementFn; excludedCount: number; unparsed?: React.ReactNode;
}) {
  const [mode, setMode] = useState<BreakdownMode>(() => (localStorage.getItem('tb-mode') === 'split' ? 'split' : 'list'));
  const [cat, setCat] = useState<string>('all');
  const [flags, setFlags] = useState<Flags>({ tbc: false, strong: false, deviation: false, risk: false, high: false, unverified: false });
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [openReq, setOpenReq] = useState<string | null>(null);
  const [activeWork, setActiveWork] = useState<string | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const [batching, setBatching] = useState(false);
  useEffect(() => { try { localStorage.setItem('tb-mode', mode); } catch { /* 存不了就算了 */ } }, [mode]);

  const byId = useMemo(() => new Map(result.items.map((i) => [i.id, i])), [result]);
  const itemOf = useMemo(() => { const m = new Map<string, WorkItem>(); for (const w of items) for (const id of w.requirementIds || []) m.set(id, w); return m; }, [items]);
  const files = useMemo(() => [...new Set([...(result.files || []).map((f) => f.name), ...result.items.map((i) => i.fileName)])], [result]);
  const pass = (it: DecompItem, w: WorkItem) => (!flags.tbc || validityOf(it) === 'tbc') && (!flags.strong || strong(it.strength)) && (!flags.risk || it.risks.length > 0)
    && (!flags.deviation || hasDeviation(it)) && (!flags.high || isHigh(it)) && (!flags.unverified || it.compliance === 'unverified')
    && (!q || (deliverableName(w) + w.title + it.text + reqText(it) + it.title).toLowerCase().includes(q.toLowerCase()));
  const anyFlag = flags.tbc || flags.strong || flags.risk || flags.deviation || flags.high || flags.unverified;
  const filtering = anyFlag || !!q;
  // 分组顺序：12 个模块按编号在前，没对上审查项、按旧类别兜底的放最后；目录里没有的名称也照样成组
  const cats = useMemo(() => {
    const known = categoryCatalog(result).map((c) => ({ label: c.label, legacy: c.legacy }));
    for (const w of items) if (!known.some((c) => c.label === w.category)) known.push({ label: w.category, legacy: false });
    return known;
  }, [result, items]);
  const reqsOf = (w: WorkItem) => (w.requirementIds || []).map((id) => byId.get(id)).filter((x): x is DecompItem => !!x);
  const groups = useMemo(() => cats.map((c) => ({
    label: c.label, legacy: c.legacy,
    rows: items.filter((w) => w.category === c.label && (cat === 'all' || cat === c.label)).sort((a, b) => tailOf(a) - tailOf(b)).map((w) => ({ w, all: reqsOf(w), reqs: reqsOf(w).filter((it) => pass(it, w)) }))
      .filter((r) => !filtering || r.reqs.length || (r.w.openTodo && !anyFlag && [deliverableName(r.w), r.w.title, r.w.sourceClause, r.w.assigneeRole, r.w.status].join(' ').toLowerCase().includes(q.toLowerCase()))),
  })).filter((g) => g.rows.length), [cats, items, byId, cat, flags, q]);
  const visible = groups.flatMap((g) => g.rows.flatMap((r) => r.reqs));
  const all = result.items.filter((i) => validityOf(i) !== 'na');
  const counts = {
    tbc: all.filter((i) => validityOf(i) === 'tbc').length, valid: all.filter((i) => validityOf(i) === 'valid').length,
    strong: all.filter((i) => strong(i.strength)).length, risk: all.filter((i) => i.risks.length).length,
    deviation: all.filter((i) => isDeviation(i.compliance)).length, clarify: all.filter((i) => i.compliance === 'clarify').length,
    high: all.filter(isHigh).length, unverified: all.filter((i) => i.compliance === 'unverified').length,
  };
  const selected = (sel && byId.get(sel)) || visible[0];

  const next = () => {
    const at = visible.findIndex((v) => v.id === selected?.id);
    const after = [...visible.slice(at + 1), ...visible.slice(0, Math.max(0, at))];
    setSel((after.find((v) => validityOf(v) === 'tbc') || after[0])?.id || null);
  };
  const toggle = (id: string) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const isOpen = (id: string) => open.has(id) || (filtering && !items.find(w => w.id===id)?.openTodo);
  /** 批量设为有效：只动待确认的，逐条提交 */
  const allValid = async (reqs: DecompItem[]) => {
    if (!onReview) return;
    setBatching(true);
    try { for (const it of reqs.filter((r) => validityOf(r) === 'tbc' && r.clauseKey)) await onReview(it.clauseKey!, { isRequirement: true, validity: 'valid', category: it.category, strength: it.strength }); }
    finally { setBatching(false); }
  };
  const progress = (reqs: DecompItem[]) => {
    const tbc = reqs.filter((i) => validityOf(i) === 'tbc').length;
    const dev = reqs.filter(hasDeviation).length;
    return { tbc, dev, valid: reqs.length - tbc, high: reqs.filter(isHigh).length, filled: reqs.filter((i) => i.compliance && i.compliance !== 'pending').length };
  };

  const toolbar = (
    <>
      <div className="tb-toolbar">
        <div className="tb-seg">
          <button type="button" className={mode === 'list' ? 'on' : ''} onClick={() => setMode('list')}><List size={12} />列表</button>
          <button type="button" className={mode === 'split' ? 'on' : ''} onClick={() => setMode('split')}><Columns2 size={12} />左右</button>
        </div>
        <span className="tb-vr" />
        <div className="tb-cats">
          <button type="button" className={cat === 'all' ? 'on' : ''} onClick={() => setCat('all')}>全部 <span>{items.length}</span></button>
          {cats.map((c) => { const n = items.filter((w) => w.category === c.label).length; return n ? <button type="button" key={c.label} className={(cat === c.label ? 'on' : '') + (c.legacy ? ' is-legacy' : '')} title={c.legacy ? LEGACY_HINT : undefined} onClick={() => setCat(c.label)}>{c.label}{c.legacy ? '（未归类）' : ''} <span>{n}</span></button> : null; })}
        </div>
        <span className="tb-grow" />
        <span className="tb-filter-label"><ListFilter size={12} />筛选</span>
        {([['tbc', `有效性待确认 ${counts.tbc}`], ['deviation', `偏差 / 澄清 ${counts.deviation + counts.clarify}`], ['strong', `强制 / 否决 ${counts.strong}`], ['risk', `有风险 ${counts.risk}`], ['high', `高风险 ${counts.high}`], ['unverified', `待验证 ${counts.unverified}`]] as const).map(([k, l]) => (
          <label key={k} className={'tb-check' + (flags[k] ? ' on' : '')}><input type="checkbox" checked={flags[k]} onChange={(e) => setFlags({ ...flags, [k]: e.target.checked })} />{l}</label>
        ))}
        <label className="tb-search"><Search size={12} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜交付物、需求、原文" /></label>
      </div>
      {unparsed || <ReviewSummary all={all} onPick={(id) => { setSel(id); setMode('split'); }} />}
      {unparsed || (
        <div className="tb-status">
          <b>{items.length} 个交付物 · {all.length} 条客户需求</b>
          <span className="is-green">有效 {counts.valid}</span><span className="is-orange">待确认 {counts.tbc}</span>
          <span>强制 / 否决 {counts.strong}</span><span className="is-red">偏差 {counts.deviation}</span><span className="is-purple">需澄清 {counts.clarify}</span>
          {excludedCount > 0 && <em>· 不适用的需求共 {excludedCount} 条，在「已排除」</em>}
        </div>
      )}
    </>
  );

  if (mode === 'list') {
    return (
      <div className="tb-root">
        {toolbar}
        <div className="tb-table">
          <div className="tb-tr is-head">
            <span className="tb-chev" />
            <Th label="交付物" hint="要交出去的东西；下面挂客户需求" />
            <Th label="客户需求" hint="条数 / 强制" w={110} />
            <Th label="有效性" hint="BSPD 拆解时判" w={90} />
            <Th label="偏差 / 澄清" hint="执行阶段填 · 高风险 · 已填" w={150} />
            <Th label="主责 / 复核" hint="一个主责" w={100} />
            <Th label="截止" hint="响应截止日" w={64} />
            <Th label="状态" hint="办理状态" w={64} />
          </div>
          {groups.map((g) => (
            <React.Fragment key={g.label}>
              <div className={'tb-group' + (g.legacy ? ' is-legacy' : '')}><b>{g.label}{g.legacy ? '（未归类）' : ''}</b><span>{g.rows.length} 个交付物 · {g.rows.reduce((n, r) => n + r.reqs.length, 0)} 条需求{g.legacy ? ` · ${LEGACY_HINT}` : ''}</span></div>
              {g.rows.map(({ w, reqs, all: mine }) => {
                const p = progress(mine);
                const name = deliverableName(w);
                return (
                <React.Fragment key={w.id}>
                  <div className="tb-workline" data-task-row={w.id}><button type="button" className="tb-tr tb-wi" aria-expanded={isOpen(w.id)} onClick={() => toggle(w.id)}>
                    <span className="tb-chev">{isOpen(w.id) ? <ChevronDown size={13} /> : <ChevronRight size={13} />}</span>
                    <span className="tb-td tb-wi-main"><b>{name}{w.amended && <em className="tb-tag">含修订</em>}</b><small>{w.side && w.side+' 侧 · '+w.stage+' · '}{name !== w.title ? `工作：${w.title}` : w.sourceClause}</small></span>
                    <span className="tb-td" style={{ width: 110 }}>{w.requirementCount != null ? mine.length+' 条 · 强制 '+(w.mandatoryCount || 0) : <span className="tb-muted">无招标需求</span>}</span>
                    <span className="tb-td" style={{ width: 90 }}>{!mine.length ? <span className="tb-muted">—</span> : p.tbc ? <Dot label={`${p.tbc} 待确认`} /> : <span className="is-green">全部有效</span>}</span>
                    <span className="tb-td" style={{ width: 150 }} title={mine.length ? `能否达成已填 ${p.filled}/${mine.length}` : undefined}>{p.dev ? <span className="is-red">{p.dev}</span> : <span className="tb-muted">—</span>}{p.high > 0 && <small className="is-red"> 高风险 {p.high}</small>}{mine.length > 0 && <small className="tb-muted"> 已填 {p.filled}/{mine.length}</small>}</span>
                    <span className="tb-td" style={{ width: 100 }} title={w.ownerReason}>{w.assigneeRole}{w.reviewerRole ? ' / ' + w.reviewerRole : ''}</span>
                    <span className="tb-td tb-muted" style={{ width: 64 }}>{w.end?.slice(5)}</span>
                    <span className="tb-td tb-muted" style={{ width: 64 }}>{!w.openTodo && (STATUS[w.status] || w.status)}</span>
                  </button>{w.openTodo && <TodoLink work={w}/>}</div>
                  {isOpen(w.id) && (
                    <div className="tb-sub">
                      {w.openTodo && !mine.length && <p className="tb-work-requirement">{w.sourceClause}</p>}
                      {!!reqs.length && <div className="tb-subtable">
                        <div className="tb-tr is-head is-sub">
                          <Th label="编号" hint="需求编号" w={60} />
                          <Th label="客户需求" hint="整理后的要求" />
                          <Th label="强度" hint="否决 / 强制 / 一般" w={84} />
                          <Th label="有效性" hint="BSPD 拆解时判" w={78} />
                          <Th label="能否达成" hint="主责在待办里填" w={84} />
                          <Th label="风险" hint="悬浮看标准" w={56} />
                          <Th label="出处" hint="文件 / 页码" w={170} />
                        </div>
                        {reqs.map((it) => (
                          <React.Fragment key={it.id}>
                            <button type="button" className={'tb-tr tb-req' + (openReq === it.id ? ' open' : '')} onClick={() => setOpenReq(openReq === it.id ? null : it.id)}>
                              <span className="tb-td tb-muted" style={{ width: 60 }}>{openReq === it.id ? <ChevronDown size={11} /> : <ChevronRight size={11} />}{it.id.slice(1)}</span>
                              <span className="tb-td tb-req-text">{it.manual && <em className="tb-tag is-manual">人工新增</em>}{reqText(it)}</span>
                              <span className={'tb-td' + (strong(it.strength) ? ' is-bold' : ' tb-muted')} style={{ width: 84 }}>{it.strength ? STRENGTH_LABEL[it.strength] : '—'}</span>
                              <span className="tb-td" style={{ width: 78 }}><ValidityChip v={validityOf(it)} /></span>
                              <span className="tb-td" style={{ width: 84 }}><ComplianceChip it={it} /></span>
                              <span className="tb-td" style={{ width: 56 }}><RiskChip it={it} /></span>
                              <span className="tb-td tb-muted" style={{ width: 170 }}>{where(it)}</span>
                            </button>
                            {openReq === it.id && <ClauseDetail it={it} workItems={items} current={w} onReview={onReview} layout="inline" />}
                          </React.Fragment>
                        ))}
                      </div>}
                      {(onAddRequirement && w.tenderKey) || (onReview && p.tbc) ? (
                        <div className="tb-sub-actions">
                          {onAddRequirement && w.tenderKey && adding !== w.id && <button type="button" className="tb-btn" onClick={() => setAdding(w.id)}><Plus size={13} />新增需求</button>}
                          {onReview && p.tbc > 0 && <button type="button" className="tb-btn" disabled={batching} onClick={() => void allValid(mine)}><Check size={13} />{p.tbc} 条待确认全部设为有效</button>}
                        </div>
                      ) : null}
                      {adding === w.id && onAddRequirement && <AddRequirement w={w} files={files} onAdd={onAddRequirement} onClose={() => setAdding(null)} />}
                    </div>
                  )}
                </React.Fragment>
                );
              })}
            </React.Fragment>
          ))}
          {!groups.length && <div className="tb-empty">没有符合条件的需求</div>}
        </div>
      </div>
    );
  }

  const active = groups.flatMap(g => g.rows).find(r => r.w.id === activeWork)?.w;
  const cur = selected ? itemOf.get(selected.id) : undefined;
  const pos = selected ? visible.findIndex((v) => v.id === selected.id) : -1;
  return (
    <div className="tb-root">
      {toolbar}
      <div className="tb-split">
        <div className="tb-list">
          {groups.map((g) => (
            <React.Fragment key={g.label}>
              <div className={"tb-list-cat" + (g.legacy ? " is-legacy" : "")} title={g.legacy ? LEGACY_HINT : undefined}>{g.label}{g.legacy ? "（未归类）" : ""}</div>
              {g.rows.map(({ w, reqs, all: mine }) => {
                const o = isOpen(w.id) || reqs.some((r) => r.id === selected?.id);
                const p = progress(mine);
                return (
                  <React.Fragment key={w.id}>
                    <div className="tb-workline" data-task-row={w.id}><button type="button" className="tb-list-wi" onClick={() => {toggle(w.id); setActiveWork(w.openTodo || onAddRequirement ? w.id : null);}}>
                      {o ? <ChevronDown size={13} /> : <ChevronRight size={13} />}<b>{deliverableName(w)}</b><span>{mine.length ? reqs.length+" 条" : "无招标需求"}</span>
                      <span className="tb-grow" />{p.tbc > 0 && <Dot label={`${p.tbc} 待确认`} />}
                    </button>{w.openTodo && <TodoLink work={w}/>}</div>
                    {o && reqs.map((it) => (
                      <button type="button" key={it.id} className={'tb-list-req' + (selected?.id === it.id && !active ? ' on' : '')} onClick={() => {setSel(it.id);setActiveWork(null);}}>
                        <span><b>{reqText(it)}</b><small>{VALIDITY_LABEL[validityOf(it)]} · {COMPLIANCE_LABEL[it.compliance || 'pending']} · {where(it)}</small></span>
                        {validityOf(it) === 'tbc' && <i className="tb-dot-only" />}
                      </button>
                    ))}
                  </React.Fragment>
                );
              })}
            </React.Fragment>
          ))}
          {!groups.length && <div className="tb-empty">没有符合条件的需求</div>}
        </div>
        <div className="tb-panel">
          {active ? (
            <div className="tb-panel-head" data-task-row={active.id}>
              <h4>{deliverableName(active)}</h4><p>{active.sourceClause}</p>{active.openTodo && <TodoLink work={active}/>}
              {onAddRequirement && active.tenderKey && (adding === active.id
                ? <AddRequirement w={active} files={files} onAdd={onAddRequirement} onClose={() => setAdding(null)} />
                : <div><button type="button" className="tb-btn" onClick={() => setAdding(active.id)}><Plus size={13} />新增需求</button></div>)}
            </div>
          ) : selected ? (
            <>
              <div className="tb-panel-head">
                <div className="tb-crumb"><span>{catLabel(result, selected.category)}  /  {cur ? deliverableName(cur) : '—'}  /  {selected.id}</span>
                  <span className="tb-nav"><span>{pos + 1} / {visible.length}</span>
                    <button type="button" aria-label="上一条" disabled={pos <= 0} onClick={() => setSel(visible[pos - 1]?.id || null)}><ChevronUp size={15} /></button>
                    <button type="button" aria-label="下一条" disabled={pos >= visible.length - 1} onClick={() => setSel(visible[pos + 1]?.id || null)}><ChevronDown size={15} /></button></span></div>
                <h4>{reqText(selected)}</h4>
                <div className="tb-panel-state"><ValidityChip v={validityOf(selected)} /><ComplianceChip it={selected} />
                  {cur && <span className="tb-muted" title={cur.ownerReason}>主责 {cur.assigneeRole}</span>}{cur?.end && <span className="tb-muted">截止 {cur.end.slice(5)}</span>}
                  <a className="tb-link" title={selected.fileName}><ExternalLink size={11} />{selected.fileName.slice(0, 32)}</a></div>
              </div>
              <ClauseDetail it={selected} workItems={items} current={cur} onReview={onReview} onDone={next} layout="panel" />
            </>
          ) : <div className="tb-empty">在左侧选择交付物或需求</div>}
        </div>
      </div>
    </div>
  );
}
