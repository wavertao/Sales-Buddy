export type WorksheetRow = { row: number; text: string; section?: string };
export type StructuredRow = WorksheetRow & {
  location: string;
  kind: 'responsibility' | 'parameter' | 'attachment';
  parties?: { name: string; mark: string }[];
  requirement?: string;
  unit?: string;
  options?: string[];
  automatic?: boolean;
};

export type TableRow = { row: number; cells: string[]; heading?: boolean };
const PARTY = /\b(?:principal|owner|company|e\s?bop|c\s?bop|bop|tnsp|nsp|aemo|contractor|supplier|(?:bess|pcs)\s+(?:supply\s+)?oem|respondent|tenderer)\b/i;
const MARK = /^(?:responsible|r|lead|provide req(?:uirements?)?\.?|comply with req\.?|support|review|approve|[aci]|nil|n\/?a|[-–—])$/i;
const AUTO = /calculated automatically|(?:supplier|respondent|tenderer)\s+(?:is\s+)?not to fill (?:out|in)/i;

function columns(cells: string[], pattern: RegExp): number[] {
  return cells.flatMap((cell, index) => pattern.test(cell) ? [index] : []);
}

export function responsibilityTable(rows: TableRow[], locate: (row: number) => string, worksheet?: string) {
  const header = rows.find(({ cells }) => columns(cells, PARTY).length >= 2 &&
    (columns(cells, /^(?:item description|description|activity|task|scope|compliance requirement)$/i).length > 0 ||
      columns(cells, /\bresponsibilit(?:y|ies)$/i).length >= 2));
  if (!header) return;
  const partyColumns = columns(header.cells, PARTY);
  const labelColumns = columns(header.cells, /^(?:item description|description|activity|task|scope|compliance requirement|requirement|work item|item(?: no\.?)?)$/i);
  const labels = labelColumns.length ? labelColumns : header.cells.flatMap((_, index) =>
    index < partyColumns[0] ? [index] : []);
  const commentColumns = columns(header.cells, /^comments?$/i);
  const body = rows.filter(({ row }) => row > header.row);
  const marks = body.flatMap(({ cells }) => partyColumns.map((index) => cells[index]).filter(Boolean));
  const narrative = marks.length > 0 && partyColumns.filter((index) => /\bresponsibilit(?:y|ies)$/i.test(header.cells[index])).length >= 2
    && marks.filter((mark) => MARK.test(mark)).length < marks.length / 2;
  if (!narrative && marks.filter((mark) => MARK.test(mark)).length < marks.length / 2) return;
  const structured: StructuredRow[] = [];
  const consumed = new Set([header.row]);
  let section = worksheet;
  for (const { row, cells } of body) {
    const labelsOnRow = labels.map((index) => cells[index]).filter(Boolean);
    const description = labelsOnRow.join(' · ');
    const parties = partyColumns.map((index) => ({ name: header.cells[index], mark: cells[index] ?? '' }));
    const comments = commentColumns.map((index) => cells[index]).filter(Boolean).join(' · ');
    if (!description && !parties.some(({ mark }) => mark)) continue;
    if (worksheet && /^item no\.?$/i.test(header.cells[labels[0]]) && labelsOnRow.length === 1
        && cells[labels[0]] && !/^\d/.test(cells[labels[0]]) && !comments && !parties.some(({ mark }) => mark)) {
      section = worksheet + ' · ' + description;
      consumed.add(row);
      continue;
    }
    const base = { row, section, location: locate(row), kind: 'responsibility' as const };
    if (narrative && parties.some(({ mark }) => mark)) {
      for (const [partyIndex, party] of parties.entries()) {
        for (const clause of party.mark.split(/\n+/).map((text) => text.trim()).filter(Boolean)) {
          if (MARK.test(clause) && !/^(?:responsible|r|lead|provide req|comply with req|support|c$)/i.test(clause)) continue;
          structured.push({ ...base, text: [description, MARK.test(clause) ? '' : clause].filter(Boolean).join(' · '),
            parties: parties.map(({ name }, index) => ({ name, mark: index === partyIndex ? MARK.test(clause) ? clause : 'Responsible' : '' })) });
        }
      }
    } else {
      structured.push({ ...base, text: [description, comments].filter(Boolean).join(' · '), parties });
    }
    consumed.add(row);
  }
  return { structured, consumed };
}

export function worksheetTables(rows: TableRow[], worksheet: string) {
  const locate = (row: number) => worksheet + ' · 第 ' + row + ' 行';
  const matrix = responsibilityTable(rows, locate, worksheet);
  const structured = matrix?.structured ?? [];
  const consumed = matrix?.consumed ?? new Set<number>();
  const generic: WorksheetRow[] = [];
  let section = worksheet;
  let fields: { description: number; document: number; unit: number; requirement: number; options: number[]; comments: number[]; labels: string[] } | undefined;
  let attachment: StructuredRow | undefined;
  for (const { row, cells, heading } of rows) {
    if (consumed.has(row)) continue;
    const desc = columns(cells, /^description$/i)[0];
    const doc = columns(cells, /^document$/i)[0];
    const unit = columns(cells, /^units?$/i)[0];
    const requirement = columns(cells, /^requirements?$/i)[0];
    const options = columns(cells, /^option\s*\d+\b/i);
    const response = columns(cells, /^(?:response|answer)(?:\s*\(.+\))?$/i);
    const comments = columns(cells, /^(?:comments?|response|answer)(?:\s*\(.+\))?$/i);
    if (desc !== undefined && ((doc !== undefined && cells.some((cell) => /^submitted\b/i.test(cell))) ||
        (doc === undefined && (options.length > 0 || response.length > 0 ||
          (unit !== undefined && requirement !== undefined) || (requirement !== undefined && comments.length > 0))))) {
      fields = { description: desc, document: doc, unit, requirement, options, comments, labels: cells };
      attachment = undefined;
      continue;
    }
    const nonempty = cells.filter(Boolean);
    if (!nonempty.length) continue;
    const text = nonempty.join(' | ');
    const numberedLabel = /^B\.\d+\.\d+(?:\.\d+)*\.?$/i.test(nonempty[0]);
    const title = /^B\.\d+\.\d+(?:\.\d+)*(?:[\s.:–—-]|$)/i.test(nonempty[0]) &&
      (nonempty.length === 1 || (numberedLabel && nonempty.length === 2 && nonempty[1].length < 100));
    const mergedTitle = heading && nonempty.length === 1 && nonempty[0].length < 100 &&
      !/[?.!。？！]$/.test(nonempty[0]) && !/^(?:please|provide|describe|specify|identify|submit|confirm|list)\b/i.test(nonempty[0]);
    if (title || (mergedTitle && !fields)) {
      section = worksheet + ' · ' + nonempty.join(' ');
      continue;
    }
    if (fields?.document !== undefined) {
      const document = cells[fields.document];
      const details = cells[fields.description];
      if (document) {
        attachment = { row, text: [document, details].filter(Boolean).join(' · '), section, location: locate(row), kind: 'attachment' };
        structured.push(attachment);
        continue;
      }
      if (details && attachment) {
        attachment.text += ' · ' + details;
        continue;
      }
    } else if (fields && cells[fields.description]) {
      const description = cells[fields.description];
      if (mergedTitle) {
        section = worksheet + ' · ' + description;
        continue;
      }
      const unitText = cells[fields.unit] || undefined;
      const requirementText = cells[fields.requirement] || undefined;
      const optionNames = fields.options.map((index) => fields!.labels[index]);
      const qualifier = [unitText && 'Units: ' + unitText, requirementText && 'Requirement: ' + requirementText,
        optionNames.length > 1 && '分方案填报：' + optionNames.join(' / '),
        ...fields.options.concat(fields.comments).flatMap((index) => cells[index] ? [fields!.labels[index] + ': ' + cells[index]] : [])];
      structured.push({ row, text: [description, ...qualifier].filter(Boolean).join(' · '),
        section, location: locate(row), kind: 'parameter', requirement: requirementText, unit: unitText,
        options: optionNames, automatic: AUTO.test(text) });
      continue;
    }
    if (/[A-Za-z一-龥]/.test(text)) generic.push({ row, text, section });
  }
  return { generic, structured };
}
