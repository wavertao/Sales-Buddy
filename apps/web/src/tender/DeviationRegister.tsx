import React, { useMemo, useState } from 'react';
import { AlertTriangle, ListFilter, Search } from 'lucide-react';
import { COMPLIANCE_LABEL, PROGRESS_LABEL, isDeviation, validityOf, type Compliance, type DecompItem, type TenderParseResult } from '../../../../packages/contracts/tender';
import { ComplianceChip, RiskChip, deliverableName, reqText, riskOf, type WorkItem } from './TenderBreakdown';

/**
 * 投标级偏差表（chao 2026-12-11）：交标前统一审。
 * 汇总所有交付物里判为 不满足 / 部分满足 / 有条件满足（偏差）和 需澄清 的需求，
 * 再加上负责人在「提交评估」里反馈的交付物级风险。数据都来自已有字段，不需要新接口。
 * 导出仍用拆标页的「导出」（Excel 里的「偏差表」「澄清清单」两张表）。
 */
type Kind = 'all' | 'not_comply' | 'partial' | 'conditional' | 'clarify';
const KIND_ORDER: Compliance[] = ['not_comply', 'partial', 'conditional', 'clarify'];
const RISK_RANK: Record<string, number> = { veto: 0, high: 1, medium: 2, low: 3, none: 4 };

export function DeviationRegister({ result, items }: { result: TenderParseResult; items: WorkItem[] }) {
  const [kind, setKind] = useState<Kind>('all');
  const [work, setWork] = useState('');
  const [highOnly, setHighOnly] = useState(false);
  const [openOnly, setOpenOnly] = useState(false);
  const [q, setQ] = useState('');
  const owner = useMemo(() => { const m = new Map<string, WorkItem>(); for (const w of items) for (const id of w.requirementIds || []) m.set(id, w); return m; }, [items]);
  const valid = useMemo(() => result.items.filter((i) => validityOf(i) !== 'na'), [result]);
  const rows = useMemo(() => valid.filter((i) => isDeviation(i.compliance) || i.compliance === 'clarify')
    .sort((a, b) => KIND_ORDER.indexOf(a.compliance!) - KIND_ORDER.indexOf(b.compliance!) || RISK_RANK[riskOf(a)] - RISK_RANK[riskOf(b)]), [valid]);
  const high = (i: DecompItem) => ['veto', 'high'].includes(riskOf(i) as string);
  const shown = rows.filter((i) => (kind === 'all' || i.compliance === kind)
    && (!work || owner.get(i.id)?.id === work) && (!highOnly || high(i)) && (!openOnly || i.reviewProgress !== 'closed')
    && (!q || [reqText(i), i.text, i.deviation, i.clarification, owner.get(i.id) && deliverableName(owner.get(i.id)!)].join(' ').toLowerCase().includes(q.toLowerCase())));
  const count = (c: Compliance) => rows.filter((i) => i.compliance === c).length;
  const devCount = rows.filter((i) => isDeviation(i.compliance)).length;
  const unfilled = valid.filter((i) => !i.compliance || i.compliance === 'pending').length;
  const unverified = valid.filter((i) => i.compliance === 'unverified').length;
  const flagged = items.filter((w) => w.status === '有风险' || (w.assessmentNote && w.status === '待指派'));
  const works = items.filter((w) => rows.some((i) => owner.get(i.id)?.id === w.id));
  const where = (i: DecompItem) => `${i.fileName} · ${i.location || i.section || ''}${i.page ? ' · 第 ' + i.page + ' 页' : ''}`;

  return (
    <div className="tb-root dev-register">
      <div className="dev-kpis">
        <div><b className={devCount ? 'is-red' : ''}>{devCount}</b><span>偏差</span><small>不满足 {count('not_comply')} · 部分满足 {count('partial')} · 有条件满足 {count('conditional')}</small></div>
        <div><b className={count('clarify') ? 'is-orange' : ''}>{count('clarify')}</b><span>需澄清</span><small>进澄清清单，等客户答复</small></div>
        <div><b className={rows.some(high) ? 'is-red' : ''}>{rows.filter(high).length}</b><span>高风险偏差</span><small>风险为否决或高</small></div>
        <div><b className={unfilled + unverified ? 'is-orange' : 'is-green'}>{unfilled + unverified}</b><span>还没定论</span><small>未填 {unfilled} · 待验证 {unverified}；交标前应清零</small></div>
      </div>

      {flagged.length > 0 && <section className="dev-flagged">
        <h4><AlertTriangle size={13} />负责人反馈的交付物风险 · {flagged.length}</h4>
        {flagged.map((w) => <div key={w.id}><button type="button" className="tb-linkbtn" onClick={w.openTodo}>{deliverableName(w)}</button><span>{w.assessmentNote}</span></div>)}
      </section>}

      <div className="tb-toolbar">
        <div className="tb-cats">
          {(['all', 'not_comply', 'partial', 'conditional', 'clarify'] as Kind[]).map((k) => (
            <button type="button" key={k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>
              {k === 'all' ? '全部' : COMPLIANCE_LABEL[k]} <span>{k === 'all' ? rows.length : count(k)}</span></button>))}
        </div>
        <span className="tb-grow" />
        <span className="tb-filter-label"><ListFilter size={12} />筛选</span>
        <select className="dev-work" aria-label="按交付物筛选" value={work} onChange={(e) => setWork(e.target.value)}>
          <option value="">全部交付物</option>{works.map((w) => <option key={w.id} value={w.id}>{deliverableName(w)}</option>)}
        </select>
        <label className={'tb-check' + (highOnly ? ' on' : '')}><input type="checkbox" checked={highOnly} onChange={(e) => setHighOnly(e.target.checked)} />只看高风险</label>
        <label className={'tb-check' + (openOnly ? ' on' : '')}><input type="checkbox" checked={openOnly} onChange={(e) => setOpenOnly(e.target.checked)} />未关闭</label>
        <label className="tb-search"><Search size={12} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜需求、原文、偏差说明" /></label>
      </div>

      {!rows.length ? <div className="tb-empty">{unfilled + unverified ? `还没有偏差或澄清。还有 ${unfilled + unverified} 条需求没定论，负责人填完后这里会自动汇总。` : '所有有效需求都判为满足，没有偏差。'}</div>
        : <div className="dev-table">
          <div className="dev-row is-head"><span>编号</span><span>交付物</span><span>客户需求 · 原文</span><span>能否达成</span><span>前提 / 偏差说明 · 澄清问题</span><span>风险</span><span>负责人 · 进度</span></div>
          {shown.map((i) => {
            const w = owner.get(i.id);
            const note = i.compliance === 'clarify' ? i.clarification : i.deviation;
            return (
              <div key={i.id} className={'dev-row' + (high(i) ? ' is-high' : '')}>
                <span className="tb-muted">{i.id}</span>
                <span>{w ? (w.openTodo ? <button type="button" className="tb-linkbtn" onClick={w.openTodo}>{deliverableName(w)}</button> : deliverableName(w)) : <span className="tb-muted">未归属</span>}</span>
                <span><b>{reqText(i)}</b><small title={i.text}>{i.text.length > 160 ? i.text.slice(0, 160) + '…' : i.text}</small><small className="tb-muted">{where(i)}</small></span>
                <span><ComplianceChip it={i} /></span>
                <span>{note ? <>{i.compliance === 'conditional' && <em className="tb-muted">前提：</em>}{note}</> : <span className="is-red">未写说明</span>}{i.basis && <small className="tb-muted">依据：{i.basis}</small>}</span>
                <span><RiskChip it={i} /></span>
                <span>{w?.assigneeRole || i.owner || '—'}<small className="tb-muted">{i.complianceBy ? i.complianceBy + (i.complianceAt ? ' · ' + i.complianceAt.slice(5, 10) : '') : ''}{i.reviewProgress ? ' · ' + PROGRESS_LABEL[i.reviewProgress] : ''}</small></span>
              </div>
            );
          })}
          {!shown.length && <div className="tb-empty">当前筛选下没有记录</div>}
        </div>}
    </div>
  );
}
