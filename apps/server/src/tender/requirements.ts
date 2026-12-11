import { randomUUID } from 'node:crypto';
import { db, put } from '../db.ts';
import { validityOf } from '../../../../packages/contracts/tender.ts';
import type {
  DecompItem, ManualRequirement, RequirementConfirm, TenderCategory, TenderParseResult, TenderRuleSet,
} from '../../../../packages/contracts/tender.ts';
import { deadlineOf, ownerFields, titleOfClause } from './pipeline.ts';

type ManualEntry = ManualRequirement & { clauseKey: string; category: TenderCategory; by: string };

function bidDocuments<T>(collection: string, bidId: string): T[] {
  const rows = db.prepare('SELECT data FROM documents WHERE collection = ? AND object_id = ? ORDER BY rowid')
    .all(collection, bidId);
  return rows.map(({ data }) => JSON.parse(String(data)) as T);
}

export function saveManualRequirement(bidId: string, input: ManualRequirement, category: TenderCategory, by: string) {
  const entry: ManualEntry = { ...input, category, by, clauseKey: `manual:${randomUUID()}` };
  put('tender_manual_requirements', entry.clauseKey, entry, null, bidId);
  return entry;
}

export function appendManualRequirements(bidId: string, result: TenderParseResult, rules: TenderRuleSet, excludedKeys: string[] = []): void {
  const rows = bidDocuments<ManualEntry>('tender_manual_requirements', bidId);
  const added = new Set([...result.items.map((item) => item.clauseKey), ...excludedKeys]);
  let no = result.items.reduce((max, item) => Math.max(max, item.no), 0);
  for (const row of rows) {
    if (added.has(row.clauseKey)) continue;
    const file = result.files.find((f) => f.name === row.fileName);
    no++;
    result.items.push({
      id: `R${String(no).padStart(4, '0')}`, no, clauseKey: row.clauseKey, workItemKey: row.workItemKey,
      category: row.category, title: titleOfClause(row.text), text: row.text, strength: row.strength, risks: [],
      fileId: file?.id || '', fileName: row.fileName, fileRole: file?.role || 'other', section: row.section || '', page: row.page,
      ...ownerFields(rules, row.category, deadlineOf(result.fields)),
      applicable: true, party: 'bidder', source: 'human', score: 0, amended: false, manual: true, validity: 'tbc',
      refined: row.refined, refinedBy: row.refined === undefined ? undefined : row.by,
    });
  }
}

export type RequirementCompliance = Required<Pick<RequirementConfirm, 'compliance' | 'complianceBy' | 'complianceAt'>>
  & Pick<RequirementConfirm, 'deviation' | 'clarification'>;

export function saveRequirementCompliance(bidId: string, clauseKey: string, confirmation: RequirementCompliance) {
  put('tender_requirement_compliance', JSON.stringify([bidId, clauseKey]), { clauseKey, confirmation }, null, bidId);
}

export function getRequirementComplianceByClause(bidId: string): Map<string, RequirementCompliance> {
  return new Map(bidDocuments<{ clauseKey: string; confirmation: RequirementCompliance }>('tender_requirement_compliance', bidId)
    .map(({ clauseKey, confirmation }) => [clauseKey, confirmation]));
}

export function applyRequirementCompliance(bidId: string, result: TenderParseResult): TenderParseResult {
  const data = getRequirementComplianceByClause(bidId);
  for (const item of result.items) {
    const confirmation = item.clauseKey && data.get(item.clauseKey);
    if (confirmation) Object.assign(item, { deviation: undefined, clarification: undefined }, confirmation);
  }
  return result;
}

export function requirementCounts(items: DecompItem[]) {
  const counts = { validCount: 0, tbcCount: 0, complianceDone: 0, deviationCount: 0, clarifyCount: 0 };
  for (const item of items) {
    const validity = validityOf(item);
    if (validity === 'na') continue;
    if (validity === 'valid') counts.validCount++;
    else counts.tbcCount++;
    if (item.compliance && item.compliance !== 'pending') counts.complianceDone++;
    if (item.compliance === 'partial' || item.compliance === 'not_comply') counts.deviationCount++;
    if (item.compliance === 'clarify') counts.clarifyCount++;
  }
  return counts;
}
