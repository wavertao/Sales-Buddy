import { packageDates, validPlanDate, type MilestoneSettings } from './tender-milestones.ts';
import type { FieldSummary } from './tender.ts';

export const publicationPattern = String.raw`(?:招标(?:文件|公告)(?:的)?(?:发布|发出|发售|发放)(?:日期|时间|日)?|标书发布(?:日期|时间|日)?|发标(?:日期|时间|日)|(?:^|[\r\n])[ \t]*(?:发布日期|发布时间)|(?:tender|rfp|rft|itt)(?:\s+document)?\s+(?:issue|release|publication)\s+date|date\s+of\s+(?:issue|publication)|issue\s+date)[ \t：:为是于\-]*(?:\r?\n[ \t]*)?((?:\d{4}\s*[-./年]\s*\d{1,2}\s*[-./月]\s*\d{1,2}日?|\d{1,2}[-./]\d{1,2}[-./]\d{4}|[A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})(?:[ \tT]*(?:at[ \t]*)?(?:[01]?\d|2[0-3])[:：][0-5]\d)?)`;

export function applyPublication(settings: MilestoneSettings, field?: FieldSummary): MilestoneSettings {
  const date = field?.values.find(v => v.value === field.value)?.normalized;
  let notice = '';
  if (!field) notice = '本次解读未找到明确的招标文件发布日期，已保留原排期。';
  else if (field.status === 'conflict' || field.status === 'multiple' || !validPlanDate(date))
    notice = '发布日期有多个取值或格式不明确，请核对原件。';
  else {
    const deadline = packageDates(settings,settings.selectedSide ?? settings.side).deadline;
    if (deadline && date > deadline) notice = '原文发布日期晚于当前截标日，请核对两个日期。';
    else return {...settings,dates:{...settings.dates,published:date},dateSources:{...settings.dateSources,published:'标书解析'},
      publishedTime:field.value.match(/(\d{1,2})[:：]([0-5]\d)\s*$/)?.[0].trim().replace('：',':').padStart(5,'0') || '',
      publicationFile:field.source,publicationNotice:''};
  }
  return {...settings,publicationNotice:notice};
}

