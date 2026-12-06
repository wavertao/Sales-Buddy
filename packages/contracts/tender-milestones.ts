export type TenderSide = 'DC' | 'AC';
export const tenderSides: readonly TenderSide[] = ['DC', 'AC'];
export type TenderDates = { published?: string; deadline: string; feedback: string; bafo: string };
export type PlanDateSource = '商机带入' | '手动填写' | '标书解析';
export type MilestoneSettings = {
  // Historical standard deliverable IDs use the original package as their namespace.
  side: TenderSide; feedback: string; bafo: string; packages?: Partial<Record<TenderSide,TenderDates>>;
  selectedSide?: TenderSide; sideSource?: '商机带入' | '手动选择';
  dates?: Partial<TenderDates>; dateSources?: Partial<Record<keyof TenderDates, PlanDateSource>>;
  publishedTime?: string; publicationFile?: string; publicationNotice?: string;
};
export const defaultMilestoneSettings: MilestoneSettings = {side:'DC',feedback:'',bafo:''};
export function validPlanDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0,10) === value;
}
export function inheritTenderPlan(existing: MilestoneSettings | undefined, opportunity?: Record<string,unknown> | null): MilestoneSettings {
  const settings = {...(existing ?? defaultMilestoneSettings)};
  if (!opportunity) return settings;
  const raw = String(opportunity.tenderSide || opportunity.projectType || '').trim().toUpperCase();
  const side = /^(AC\s*(侧)?|交流侧)$/.test(raw) ? 'AC' : /^(DC\s*(侧)?|直流侧)$/.test(raw) ? 'DC' : undefined;
  if (!settings.selectedSide && side) { settings.selectedSide=side; settings.sideSource='商机带入'; }
  const fields = {published:opportunity.tenderPublishedAt,deadline:opportunity.tenderDeadlineAt ?? opportunity.bidDeadline};
  for (const key of ['published','deadline'] as const) {
    const date = String(fields[key] || '').slice(0,10);
    if (settings.dates?.[key] === undefined && validPlanDate(date)) {
      settings.dates={...settings.dates,[key]:date};
      if (key==='published') settings.publishedTime=String(fields[key]).match(/[T ]([01]\d|2[0-3]):([0-5]\d)/)?.[0].slice(1) || '';
      settings.dateSources={...settings.dateSources,[key]:'商机带入'};
    }
  }
  return settings;
}
export function packageDates(settings: MilestoneSettings, side: TenderSide): TenderDates {
  return {feedback:side===settings.side ? settings.feedback : '',bafo:side===settings.side ? settings.bafo : '', deadline:'',
    ...settings.packages?.[side], ...settings.dates};
}

type Template = {
  key: string; name: string; node: number; output: string; requirement: string; role: string;
  window?: [number, number]; acWindow?: [number, number]; rfp?: 'feedback' | 'bafo';
};
const template: Template[] = [
  { key:'release', name:'标书发布', node:1, window:[0,0], role:'SLS', output:'招标文件及发布记录', requirement:'保存正式发布版本、文件清单和发布通知。' },
  { key:'stage-2', name:'招标文件拆解截止', node:2, window:[1,3], role:'PM', output:'招标文件拆解表', requirement:'逐条记录招标要求、责任人、响应材料及截止时间。' },
  { key:'stage-3', name:'投标启动会 KoM', node:3, window:[1,3], role:'PM', output:'启动会纪要与分工表', requirement:'记录会议结论、职责分工和待办事项。' },
  { key:'stage-4', name:'澄清截止', node:4, window:[10,10], role:'SC', output:'澄清问题及书面答复', requirement:'汇总已发出的澄清问题、提交记录和收到的书面答复。' },
  { key:'stage-5', name:'技术配置截止', node:5, window:[15,20], role:'SC', output:'技术配置确认表', requirement:'提交配置清单、关键参数、技术偏差和确认版本。' },
  { key:'commercial', name:'商务文件截止', node:5, window:[20,25], acWindow:[25,30], role:'SLS', output:'商务投标文件', requirement:'汇总商务条款、报价、商务偏差及所需签章材料。' },
  { key:'atb', name:'ATB评审截止', node:5, window:[30,30], role:'PM', output:'ATB评审结论', requirement:'归集评审材料、审批结论及遗留问题处理记录。' },
  { key:'stage-6', name:'投标截止', node:6, window:[30,30], role:'SLS', output:'投标提交文件及回执', requirement:'保存正式投标版本、提交时间和接收凭证。' },
  { key:'feedback', name:'评标反馈', node:7, rfp:'feedback', role:'SLS', output:'评标反馈记录', requirement:'按 RFP 收集评标意见及后续响应要求。' },
  { key:'bafo', name:'BAFO提交 / BAFO Submission', node:8, rfp:'bafo', role:'SLS', output:'BAFO最终报价及提交凭证', requirement:'按 RFP 提交最终报价，保存确认版本及回执。' },
];
const day = 86400000;
export function packageDeadline(projectDeadline: string, dates: TenderDates) {
  if (dates.deadline) return dates.deadline;
  if (dates.published) return new Date(Date.parse(dates.published) + 30 * day).toISOString().slice(0,10);
  return projectDeadline.slice(0,10);
}
export function tenderMilestones(deadline: string, settings = defaultMilestoneSettings, published?: string, fixedDeadline = false) {
  const release = published ? Date.parse(published) : Date.parse(deadline.slice(0,10)) - 30 * day;
  const span = fixedDeadline && published ? (Date.parse(deadline.slice(0,10)) - release) / day : 30;
  const date = (offset: number) => new Date(release + Math.round(offset * span / 30) * day).toISOString().slice(0,10);
  let previous = 0;
  return template.map(t => {
    const range = (settings.selectedSide ?? settings.side) === 'AC' && t.acWindow ? t.acWindow : t.window;
    const [first,last] = range ?? [0,0];
    const rfpDate = t.rfp ? settings[t.rfp] : '';
    const start = range ? date(first) : rfpDate;
    const end = range ? date(last) : rfpDate;
    const rule = t.rfp ? '按照 RFP 要求' : last === 0 ? 'n' : first === last ? 'n+'+last : 'n+'+first+'–'+last;
    const days = range ? Math.max(0,last-previous) : 0;
    if (range) previous = last;
    return { ...t, start, end, rule, days };
  });
}

export function tenderPackages(deadline: string, settings = defaultMilestoneSettings) {
  const side = settings.selectedSide;
  if (!side) return [];
  const dates = packageDates(settings, side);
  const cutoff = packageDeadline(deadline,dates);
  return tenderMilestones(cutoff, { ...dates, side }, dates.published, !!dates.deadline).map(s => ({
    ...s, ...(s.key === 'stage-6' && cutoff !== s.end ? {start:cutoff,end:cutoff,rule:'按标书截止日'} : {}),
    side, taskKey: side === settings.side ? s.key : side + '-' + s.key,
    planId: 'milestone-' + side + '-' + s.key, planTitle: side + '侧 · ' + s.name,
  }));
}
