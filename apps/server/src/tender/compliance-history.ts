import { AppError, type User } from '../../../../packages/contracts/index.ts';
import type { BidDoc, P9Bid } from '../../../../packages/contracts/p9.ts';
import type { ComplianceHistory, TenderParseResult } from '../../../../packages/contracts/tender.ts';
import { allowedRecord } from '../crm.ts';
import { db, get } from '../db.ts';
import { getRequirementComplianceByClause, requirementClauseKey } from './requirements.ts';

export function complianceHistory(user: User, reviewItem: string, exclude?: string): ComplianceHistory[] {
  const candidates = db.prepare(`SELECT DISTINCT object_id AS bidId FROM documents
    WHERE collection = 'tender_requirement_compliance' AND object_id IS NOT NULL`).all();
  const documents = db.prepare(`SELECT data FROM records WHERE type = 'bid_doc' AND customer_id = ?
    AND (entity_id = ? OR json_extract(data, '$.bidId') = ?)`);
  const history: ComplianceHistory[] = [];
  for (const candidate of candidates) {
    const bidId = String(candidate.bidId);
    if (bidId === exclude) continue;
    let bid: P9Bid;
    try { bid = allowedRecord(user, bidId, 'bid') as P9Bid; }
    catch (error) {
      if (error instanceof AppError && ['FORBIDDEN', 'NOT_FOUND', 'INVALID_ARGUMENT'].includes(error.code)) continue;
      throw error;
    }
    const confirmations = getRequirementComplianceByClause(bidId);
    const docs = documents.all(bid.customerId, bidId, bidId)
      .map(({ data }) => JSON.parse(String(data)) as BidDoc)
      .filter(doc => doc.bidId === bidId && typeof doc.tenderRunId === 'string')
      .sort((a, b) => (b.roundNo ?? 1) - (a.roundNo ?? 1)
        || b.version.localeCompare(a.version, undefined, { numeric: true })
        || (b.createdAt ?? '').localeCompare(a.createdAt ?? '')
        || (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
    const seen = new Set<string>();
    for (const doc of docs) {
      const run = get<TenderParseResult>('tender_runs', String(doc.tenderRunId));
      if (!run) continue;
      for (const item of run.items) {
        const key = requirementClauseKey(run, item);
        const confirmation = confirmations.get(key);
        if (!confirmation || (confirmation.compliance !== 'comply' && confirmation.compliance !== 'conditional') || seen.has(key)) continue;
        seen.add(key);
        if (item.reviewItem !== reviewItem) continue;
        const { compliance, deviation, basis, complianceBy, complianceAt } = confirmation;
        history.push({
          bidId, bidName: bid.name, clauseKey: key, refined: item.refined || item.summary,
          compliance, deviation, basis, complianceBy, complianceAt,
        });
      }
    }
  }
  return history.sort((a, b) => (b.complianceAt ?? '').localeCompare(a.complianceAt ?? '')).slice(0, 10);
}
