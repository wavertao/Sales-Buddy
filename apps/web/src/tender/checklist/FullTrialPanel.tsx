import { useState } from 'react';
import { ChevronDown, ChevronRight, CircleAlert, X } from 'lucide-react';
import type { FullTrialJob, FullTrialSummary } from '../../../../../packages/contracts/tender';

/** 无样本占比超过这个值，就提示「样本太少，结论参考价值有限」 */
const LOW_COVERAGE = 0.5;

const hasDifference = (issue: FullTrialSummary['issues'][number]) =>
  issue.extra > 0 || issue.missing > 0 || issue.wrong > 0;

/**
 * 全量试跑：运行中是一条细进度条；跑完是一张紧凑的结果卡。
 * 先看有差异或证据待复核的审查项，按模块的明细默认收起；取消不出卡片，由页面给一句提示。
 */
export function FullTrialPanel({ job, cancelling, onCancel, onClose, onJump }: {
  job: FullTrialJob; cancelling: boolean; onCancel: () => void; onClose: () => void; onJump: (itemId: string) => void;
}) {
  const [modules, setModules] = useState(false);
  const { progress, summary } = job;
  const message = progress.message.replace(/^第 \d+ \/ \d+ 份标书 · /, '');

  if (job.status === 'running') return (
    <section className="cl-full-run" aria-label="全量试跑进度">
      <b role="status">全量试跑中 · 第 {Math.min(progress.bidsDone + 1, progress.bidsTotal)} / {progress.bidsTotal} 份标书</b>
      <small>{message}</small>
      <progress aria-label="已完成标书" max={Math.max(1, progress.bidsTotal)} value={progress.bidsDone} />
      <button className="rp-btn cl-sm" disabled={cancelling} onClick={onCancel}>{cancelling ? '正在取消…' : '取消'}</button>
    </section>
  );
  if (job.status === 'cancelled' && !summary) return null;

  const t = summary?.totals;
  const differences = summary?.issues.filter(hasDifference) ?? [];
  const pending = summary?.issues.filter((issue) => (issue.pending ?? 0) > 0) ?? [];
  const issueHeading = pending.length
    ? differences.length ? '有差异或待复核的审查项' : '待复核的审查项'
    : '有差异的审查项';
  const covered = t ? t.items - t.noSample : 0;
  const lowCoverage = !!t && t.items > 0 && t.noSample / t.items > LOW_COVERAGE;
  return (
    <section className="rp-card cl-full-panel" aria-label="全量试跑结果">
      <header>
        <b>{job.status === 'done' ? '全量试跑结果' : job.status === 'failed' ? '全量试跑未完成' : '全量试跑（已取消）'}</b>
        {t && <span className="cl-full-stats">
          <span>{t.items} 条</span>
          <span className="is-ok">通过 {t.passed}</span>
          <span className={differences.length ? 'is-bad' : ''}>有差异 {differences.length}</span>
          {pending.length > 0 && <span>待复核 {pending.length}</span>}
          <span className="is-gray" title="选中的标书都没涉及这一条，视为通过">无样本 {t.noSample}</span>
        </span>}
        <span className="rp-grow" />
        <button className="rp-icon" aria-label="关闭试跑结果" onClick={onClose}><X size={14} /></button>
      </header>
      {job.error && <p className="rp-msg is-red">{job.error}</p>}
      {summary && <>
        {lowCoverage && <p className="cl-full-warn"><CircleAlert size={13} />
          这次选的标书只覆盖到 {covered} 条（{Math.round((covered / t!.items) * 100)}%），其余按「无样本」视为通过。想让结论更可靠，多选几份类型不同的标书再跑。</p>}
        {job.status === 'failed' && <p className="cl-full-warn"><CircleAlert size={13} />统计只包含已跑完的标书，单项试跑记录没有更新。</p>}

        {summary.issues.length ? <div className="cl-full-issues">
          <small>{issueHeading}{job.status === 'done' && ' · 点击查看对比明细'}</small>
          <div>
            {summary.issues.map((i) => <button key={i.itemId} className="cl-full-issue" disabled={job.status !== 'done'} onClick={() => onJump(i.itemId)}>
              <b>{i.name}</b>
              <span>{[
                i.extra && `多了 ${i.extra}`,
                i.missing && `少了 ${i.missing}`,
                i.wrong && `判错 ${i.wrong}`,
                i.pending && `红线数值证据待复核 ${i.pending} 条`,
              ].filter(Boolean).join(' · ')}</span>
            </button>)}
          </div>
        </div> : job.status === 'done' && <p className="rp-hint">没有发现差异。</p>}

        <button className="cl-full-toggle" onClick={() => setModules((v) => !v)}>
          {modules ? <ChevronDown size={12} /> : <ChevronRight size={12} />}按模块查看
        </button>
        {modules && <table className="cl-full-table">
          <thead><tr><th>模块</th><th>通过</th><th>有差异</th>{pending.length > 0 && <th>待复核</th>}<th>无样本</th></tr></thead>
          <tbody>{summary.byModule.map((m) => {
            const moduleDifferences = differences.filter((issue) => issue.moduleId === m.moduleId).length;
            const modulePending = pending.filter((issue) => issue.moduleId === m.moduleId).length;
            return <tr key={m.moduleId} className={moduleDifferences ? 'is-bad' : m.passed || modulePending ? '' : 'is-gray'}>
              <td>{m.name}</td><td>{m.passed || '—'}</td><td>{moduleDifferences || '—'}</td>
              {pending.length > 0 && <td>{modulePending || '—'}</td>}<td>{m.noSample || '—'}</td>
            </tr>;
          })}</tbody>
        </table>}

        <p className="cl-full-meta">{summary.bids.map((bid) => bid.name).join('、')}
          {job.actualCalls != null && ` · 模型调用 ${job.actualCalls} 次`}
          {job.durationMs != null && ` · 耗时 ${Math.round(job.durationMs / 1000)} 秒`}
          {` · 草稿修订 ${summary.draftRev}`}
        </p>
      </>}
    </section>
  );
}
