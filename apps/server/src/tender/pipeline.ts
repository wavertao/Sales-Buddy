import { normalizeChecklistCategory } from './checklist-migration.ts';
import { startParsePhase, measureParsePhase, withParseStats } from '../parse-stats.ts';
import { now, uid } from '../db.ts';
import type {
  DecompItem, ExcludedClause, FieldHit, FieldSummary, FileRole, JudgeSummary, OverrideLink, ParsedFile, RulePreviewClause, Severity, Strength, JudgeSource,
  TenderCategory, TenderParseResult, TenderProgress, TenderProjectType, TenderRuleSet, ReviewItem,
} from '../../../../packages/contracts/tender.ts';
import { baseRisk, BUILTIN_MODULES, DEFAULT_BIDDER_ALIASES, keywordsPattern, rulePattern } from '../../../../packages/contracts/tender.ts';
import { missingChecks, programChecks, scopedChecklistEvidence } from './checks.ts';
import { extOf, extractFile, HEADING_MARK, newDedupe, type Extracted, type SourceFile } from './extract.ts';
import type { StructuredRow } from './structured-tables.ts';
import { clauseKey, isExactSourceFragment, type Candidate, type JudgeOutcome, type JudgeRunner, type Verdict } from './judge.ts';
import { mergeVerdict, type Merged } from './merge.ts';

/**
 * 标书解析流水线（不传 judge 时是纯规则，可复现）：
 *   1 抽取：extract.ts 把每个文件变成按页文本
 *   2 文件角色：文件名正则 + 前两页关键词打分，决定效力顺序和是否拆条款
 *   3 章节切分：标题正则把正文切成章节，再按列表项 / 句末把章节切成条款
 *   4 条款打标：分类得分、强制项强度、风险命中
 *   5 包级汇总：关键字段（多文件取值对比 → 采用值 / 被修订 / 矛盾）、修订与澄清对原条款的引用、拆标分解表（责任角色 + 倒排截止）
 * 规则全部来自 TenderRuleSet，本文件不写死业务口径。
 * 传了 judge 时第 4 步多一道：规则放宽筛出候选，模型逐批判断，merge.ts 决定采纳谁的结论。
 */

const MAX_OVERRIDES = 200;
export const CLAUSE_TEXT_CAP = 600;
const STRENGTH_RANK: Record<Strength, number> = { prohibited: 4, mandatory: 3, required: 2, recommended: 1 };
const SEVERITY_RANK: Record<Severity, number> = { high: 3, medium: 2, low: 1 };

const safe = (src: string, flags = 'iu'): RegExp | null => { try { return new RegExp(src, flags); } catch { return null; } };
/** 关键词转正则：英文开头的词加左边界（cell 不该命中 cancellation），其余按原样（允许 non-?compliance 这类简写）。 */
const keywordRe = (kw: string) => safe((/^[A-Za-z]/.test(kw) ? '\\b' : '') + kw, 'giu');

type Compiled = ReturnType<typeof compile>;
export function compile(rules: TenderRuleSet) {
  const on = <T extends { enabled: boolean }>(xs: T[]) => xs.filter((x) => x.enabled);
  // 必查词并进强制项 / 风险规则：命中即送审，并且走同一套否决、高风险护栏
  const must = on(rules.guards?.mustWords || []);
  const mustMandatory = must.filter((m) => m.level !== 'risk').map((m) => ({ id: m.id, label: `必查词：${m.word}`, pattern: '', keywords: [m.word], strength: m.level as 'prohibited' | 'mandatory', enabled: true }));
  const mustRisks = must.filter((m) => m.level === 'risk').map((m) => ({ id: m.id, label: `必查词：${m.word}`, pattern: '', keywords: [m.word], severity: 'high' as const, category: m.category || ('commercial' as const), advice: '必查词命中，请人工核对', enabled: true }));
  rules = { ...rules, mandatory: [...rules.mandatory, ...mustMandatory], risks: [...rules.risks, ...mustRisks] };
  return {
    /** 审查项的检索词：命中就一定送审，并提示模型可能相关的审查项 */
    items: on(rules.items || []).flatMap((item) => {
      const terms = item.terms.filter((term) => term.trim()).sort((a, b) => b.length - a.length);
      const re = terms.length ? safe(keywordsPattern(terms), 'giu') : undefined;
      return re ? [{ item, re, name: compactItemName(item.name) }] : [];
    }),
    rules,
    roles: on(rules.fileRoles).map((r) => ({
      rule: r,
      names: r.namePatterns.map((p) => safe(p)).filter(Boolean) as RegExp[],
      kws: r.contentKeywords.map((k) => keywordRe(k)).filter(Boolean) as RegExp[],
    })),
    headings: on(rules.headings).map((h) => ({ rule: h, re: safe(h.pattern) })).filter((h) => h.re) as { rule: TenderRuleSet['headings'][number]; re: RegExp }[],
    categories: on(rules.categories).map((c) => ({ rule: c, kws: c.keywords.map(keywordRe).filter(Boolean) as RegExp[] })),
    mandatory: on(rules.mandatory).map((m) => ({ rule: m, re: rulePattern(m) ? safe(rulePattern(m)) : null })).filter((m) => m.re) as { rule: TenderRuleSet['mandatory'][number]; re: RegExp }[],
    fields: on(rules.fields).map((f) => ({ rule: f, re: safe(f.pattern, 'giu') })).filter((f) => f.re) as { rule: TenderRuleSet['fields'][number]; re: RegExp }[],
    risks: on(rules.risks).map((r) => ({ rule: r, re: rulePattern(r) ? safe(rulePattern(r)) : null })).filter((r) => r.re) as { rule: TenderRuleSet['risks'][number]; re: RegExp }[],
  };
}

const compactItemName = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
type Requirement = NonNullable<Verdict['requirements']>[number];

function reviewHits(items: Compiled['items'], text: string) {
  const compact = compactItemName(text);
  return items.flatMap(({ item, re, name }) => {
    const named = Boolean(name && compact.includes(name));
    const matches = [...text.matchAll(re)].map((match) => compactItemName(match[0]));
    if (named) matches.push(name);
    const specificity = Math.max(0, ...matches.map((match) => match.length));
    return named || specificity ? [{ item, named, matches, specificity }] : [];
  }).sort((a, b) => Number(b.named) - Number(a.named) || b.specificity - a.specificity);
}

function ruleRequirement(text: string, hits: ReturnType<typeof reviewHits>): Requirement {
  const [selected, ...others] = hits;
  if (!selected) return { text };
  return {
    text, reviewItem: selected.item.id,
    alsoInvolved: others.filter((hit) => hit.named || hit.matches.some((match) =>
      selected.matches.includes(match) || !selected.matches.some((selectedMatch) => selectedMatch.includes(match))
    )).map((hit) => hit.item.id),
  };
}

function requirementParts(text: string) {
  return text.split(SENTENCE_SPLIT).flatMap((sentence) => sentence.split(/[，,]\s*|并且|以及|同时|\s+and\s+/iu))
    .map((part) => part.trim()).filter(Boolean);
}

const requirementCue = /须|[应需](?:当|确保|满足|具备|包括|达到|采用|符合|记录|校准|检查|核对|复核|验收)|提交|提供|完成|使用|不少于|不低于|不得|\b(must|shall|required|submit|provide|complete|perform|conduct)\b/iu;

/** 各片段都有义务线索、且至少涉及两种审查项归属时，才在规则兜底中拆开。 */
function splitRuleRequirements(items: Compiled['items'], text: string) {
  const parts = requirementParts(text);
  if (parts.length < 2 || parts.some((part) => !requirementCue.test(part))) return [];
  const requirements = parts.map((part) => ruleRequirement(part, reviewHits(items, part)));
  return requirements.every((req) => req.reviewItem)
    && new Set(requirements.map((req) => req.reviewItem)).size > 1 ? requirements : [];
}

const requirementTextKey = (text: string) => text.trim().replace(/[。；;！？.!?]+$/u, '').trim();

function groupRequirements(
  requirements: Requirement[], reviewById: ReadonlyMap<string, ReviewItem>, items: Compiled['items'], preferredId?: string,
) {
  // 同一段原文只生成一条；分组与审查项、模块无关。
  const groups = new Map<string, { text: string; entries: Requirement[] }>();
  for (const req of requirements) {
    const key = requirementTextKey(req.text);
    const group = groups.get(key) || { text: req.text, entries: [] };
    group.entries.push(req);
    groups.set(key, group);
  }
  return [...groups.values()].map(({ text, entries }) => {
    const ids = new Set(entries.flatMap((req) => [req.reviewItem, ...(req.alsoInvolved || [])])
      .filter((id): id is string => Boolean(id && reviewById.has(id))));
    const selectedIds = new Set(entries.map((req) => req.reviewItem).filter((id): id is string => Boolean(id && ids.has(id))));
    const selectedId = selectedIds.size > 1
      ? reviewHits(items, text).find(({ item }) => selectedIds.has(item.id))?.item.id
        || (preferredId && selectedIds.has(preferredId) ? preferredId : undefined) || selectedIds.values().next().value
      : selectedIds.values().next().value;
    const selectedEntries = entries.filter((entry) => selectedId && entry.reviewItem === selectedId);
    const values = selectedEntries.some((entry) => entry.values === null) ? null
      : selectedEntries.length && selectedEntries.every((entry) => entry.values !== undefined)
        ? selectedEntries.flatMap((entry) => entry.values ?? []) : undefined;
    const redLines = selectedEntries.some((entry) => entry.redLines !== undefined)
      ? [...new Set(selectedEntries.flatMap((entry) => entry.redLines || []))] : undefined;
    const redLineEvidence = selectedEntries.flatMap((entry) => entry.redLineEvidence || []);
    let strength: Strength | undefined;
    const risks = new Map<string, Verdict['risks'][number]>();
    for (const entry of entries) {
      if (entry.strength && (!strength || STRENGTH_RANK[entry.strength] > STRENGTH_RANK[strength])) strength = entry.strength;
      for (const risk of entry.risks || []) {
        const label = risk.label.replace(/\s+/g, '');
        const prior = risks.get(label);
        if (!prior || SEVERITY_RANK[risk.severity] > SEVERITY_RANK[prior.severity]) risks.set(label, risk);
      }
    }
    const reviewItem = selectedId ? reviewById.get(selectedId) : undefined;
    const reportedPoints = new Set(entries.filter((req) => req.reviewItem === selectedId).flatMap((req) => req.missingPoints || []));
    const missingPoints = [...new Set(reviewItem?.points?.filter((point) => reportedPoints.has(point)))];
    return {
      text, strength, values, redLines, redLineEvidence, risks: entries.some((entry) => entry.risks !== undefined) ? [...risks.values()] : undefined,
      category: (entries.find((req) => req.reviewItem === selectedId)?.category ?? entries[0].category) ?? undefined,
      reviewItem, missingPoints: missingPoints.length ? missingPoints : undefined,
      alsoInvolved: selectedId ? [...ids].filter((id) => id !== selectedId) : [],
    };
  });
}

// 只有本身写出禁令或触发条件的片段，才足以单独作为否决依据。
const standaloneVeto = /不得|严禁|禁止|不允许|(?:如|若|未|不符合|逾期).*(?:否则|即|将|视为|废标|否决)|\b(?:if|unless|without|late|non-?compliant|incomplete)\b|\b(?:must|shall|may) not\b/iu;
const dependentVeto = /^(?:否则|不然|届时|因此|(?:其|该)(?:投标|报价)|otherwise\b|then\b|in that case\b)/iu;
const independentVetoNeighbor = /(?:还|另|仍|也)(?:需|应|须|必须)|(?:并|但)(?:需|应|须|必须|要)|\b(?:also (?:must|shall)|(?:must|shall) also|but (?:must|shall)|in addition)\b/iu;
const openVetoCondition = /(?:如|若|未(?:按|提交|提供|满足|通过)|不符合|逾期)[^。；！？]*的?$|^(?:if|unless|when|where)\b/iu;

function omittedRuleGuards(c: Compiled, text: string, fragmentTexts: string[], ruleSplit: boolean, incompleteSplit: boolean) {
  let cursor = 0;
  const parts = requirementParts(text).map((part) => {
    const start = text.indexOf(part, cursor);
    cursor = start + part.length;
    return { text: part, start, end: cursor };
  });
  // 拆分只提供原文，没有位置。重复文本只能确认覆盖一处。
  const spans = fragmentTexts.map((fragment) => {
    const start = text.indexOf(fragment);
    return { text: fragment, start, end: start + fragment.length };
  });
  const whole = { text, start: 0, end: text.length };
  type Risk = Merged['risks'][number];
  const omitted = new Map<typeof whole, { prohibited?: boolean; requirementStrength?: Strength; incomplete?: boolean; risks: Risk[] }>();
  const superseded = new Map<string, typeof whole>();
  const vetoParts = new Set<typeof whole>();
  const hasVeto = (part: typeof whole) => c.mandatory.some(({ rule, re }) => rule.strength === 'prohibited' && re.test(part.text));
  const conditional = (part: typeof whole | undefined) => Boolean(part && openVetoCondition.test(requirementTextKey(part.text))
    && !/(?:不得|严禁|禁止).*(?:还|另|同时)/u.test(part.text));
  const hasCoverage = (part: typeof whole) => {
    const end = part.start + requirementTextKey(part.text).length;
    const cue = requirementCue.exec(part.text);
    const obligationStart = cue ? part.start + cue.index : part.start;
    return spans.some((span) => span.start <= obligationStart && span.end >= end);
  };
  const collect = (re: RegExp, risk?: Risk) => {
    const covering = spans.filter((span) => re.test(span.text));
    for (const hit of text.matchAll(new RegExp(re.source, re.flags + 'g'))) {
      const start = hit.index!;
      const end = start + hit[0].length;
      const partIndex = spans.length
        ? parts.findIndex((part) => start >= part.start && end <= part.end && re.test(part.text))
        : -1;
      const containingPart = parts[partIndex];
      if (risk && risk.severity !== 'high' && containingPart) continue;
      const previousPart = parts[partIndex - 1];
      const nextPart = parts[partIndex + 1];
      const linked = !risk && containingPart
        ? dependentVeto.test(containingPart.text) || (conditional(previousPart) && !standaloneVeto.test(containingPart.text))
          ? previousPart
          : nextPart && hasVeto(nextPart) && (dependentVeto.test(nextPart.text) || (conditional(containingPart) && !standaloneVeto.test(nextPart.text)))
            ? nextPart : undefined
        : undefined;
      const supersededSpan = risk && spans.find((span) => superseded.has(span.text) && start >= span.start && end <= span.end);
      const vetoContext = supersededSpan ? superseded.get(supersededSpan.text) : undefined;
      const part = vetoContext ?? (containingPart && (risk || (
        standaloneVeto.test(containingPart.text) && !linked
        && !dependentVeto.test(containingPart.text)
        && !(previousPart && !re.test(previousPart.text) && openVetoCondition.test(previousPart.text))
      )) ? containingPart : whole);
      // 否决还需要覆盖完整的依据，不能只覆盖「视为无效」之类的后果。
      const evidenceStart = risk ? start : linked && containingPart ? Math.min(containingPart.start, linked.start) : part.start;
      const rightmost = linked && containingPart ? linked.end > containingPart.end ? linked : containingPart : part;
      const evidenceEnd = risk ? end : rightmost.start + requirementTextKey(rightmost.text).length;
      if (covering.some((span) => (!risk || !superseded.has(span.text)) && evidenceStart >= span.start && evidenceEnd <= span.end)) continue;
      const missing = omitted.get(part) ?? { risks: [] };
      if (!risk) {
        missing.prohibited = true;
        if (ruleSplit) {
          // 规则拆分的条件片段和后果片段可能各自带否决词；补回完整废标条款后，
          // 已被这条完整依据覆盖的片段不能再单独计一次否决。
          if (part === whole) {
            for (const span of spans) {
              const spanContentEnd = span.start + requirementTextKey(span.text).length;
              const related = linked ? span.start >= evidenceStart && spanContentEnd <= evidenceEnd
                : span.start < end && spanContentEnd > start;
              if (related && hasVeto(span) && !independentVetoNeighbor.test(span.text)) superseded.set(span.text, part);
            }
          }
        } else if (containingPart) {
          vetoParts.add(containingPart);
          if (linked) vetoParts.add(linked);
          for (const span of spans) {
            const coversHitInPart = span.start >= containingPart.start && span.end <= containingPart.end
              && start >= span.start && end <= span.end && re.test(span.text);
            const coversDependentPart = linked && span.start >= linked.start && span.end <= linked.end;
            if ((coversHitInPart || coversDependentPart) && !independentVetoNeighbor.test(span.text)) {
              // 仅摘到否决后果的子项由完整证据代替，其余独立子项继续保留。
              superseded.set(span.text, part);
            }
          }
        }
      } else if (!missing.risks.some((entry) => entry.label === risk.label)) missing.risks.push(risk);
      omitted.set(part, missing);
    }
  };
  for (const { rule, re } of c.mandatory) if (rule.strength === 'prohibited') collect(re);
  for (const { rule, re } of c.risks) {
    const { label, severity, advice } = rule;
    if (ruleSplit || severity === 'high') collect(re, { label, severity, advice });
  }
  if (!ruleSplit && spans.length) {
    for (const part of parts) {
      if (hasCoverage(part) || vetoParts.has(part) || dependentVeto.test(part.text)) continue;
      const mandatory = c.mandatory.some(({ rule, re }) => rule.strength === 'mandatory' && re.test(part.text));
      if (!mandatory && !(incompleteSplit && !conditional(part) && requirementCue.test(part.text))) continue;
      const prior = omitted.get(part);
      if (prior?.prohibited) continue;
      omitted.set(part, { ...prior, risks: prior?.risks ?? [], requirementStrength: mandatory ? 'mandatory' : 'required', incomplete: incompleteSplit });
    }
  }
  const unresolvedSplit = incompleteSplit && ![...omitted.values()].some((entry) => entry.requirementStrength || entry.prohibited);
  if (unresolvedSplit && !parts.every(hasCoverage)) {
    const prior = omitted.get(whole);
    omitted.set(whole, { ...prior, risks: prior?.risks ?? [], incomplete: true });
  }
  return { missing: [...omitted].map(([part, missing]) => ({ ...part, ...missing })), superseded, unresolvedSplit };
}

// ---------- 2 文件角色 ----------
function classifyRole(c: Compiled, f: Extracted): { role: FileRole; label: string; score: number; precedence: number; extract: boolean } {
  const head = f.pages.slice(0, 2).map((p) => p.text).join('\n').slice(0, 8000);
  // 整包里的文件夹名（如「A.2 SLD」「Appendix B - Returnable Schedules」）也说明了文件是什么
  const folder = f.path.split('/').slice(0, -1).join('/');
  let best = { role: 'other' as FileRole, label: '其他', score: 0, precedence: 25, extract: true };
  for (const { rule, names, kws } of c.roles) {
    let score = 0;
    for (const re of names) { if (re.test(f.name)) score += 3; else if (folder && re.test(folder)) score += 2; }
    for (const re of kws) { re.lastIndex = 0; if (re.test(head)) score += 1; }
    if (score > best.score || (score === best.score && score > 0 && rule.precedence > best.precedence)) {
      best = { role: rule.role, label: rule.label, score, precedence: rule.precedence, extract: rule.extractClauses };
    }
  }
  return best;
}

// ---------- 3 章节与条款切分 ----------
type Section = { title: string; number?: string; page: number };
type Clause = { text: string; page: number; section: Section; location?: string; structured?: StructuredRow };

type RowDecision = {
  party?: 'bidder' | 'owner' | 'other';
  evidence?: string;
  tags?: string[];
  requirementType?: DecompItem['requirementType'];
  excludedBecause?: string;
  reviewReason?: string;
  reason?: string;
};

function partyName(value: string) {
  return value.normalize('NFKC').toLowerCase().replace(/\s+responsibilit(?:y|ies)\s*$/i, '')
    .replace(/[^a-z0-9]/g, '').replace(/^besssupplycontractor$/, 'besscontractor');
}

function decideStructured(row: StructuredRow, aliases: readonly string[]): RowDecision {
  if (row.kind !== 'responsibility') {
    return {
      requirementType: row.kind === 'attachment' ? 'attachment' : row.requirement?.trim() ? 'confirmation' : 'fill',
      tags: (row.options?.length ?? 0) > 1 ? ['分方案填报'] : undefined,
      excludedBecause: row.automatic ? '自动计算，无需供应商填报' : undefined,
    };
  }
  const names = new Set(aliases.map(partyName).filter(Boolean));
  const parties = (row.parties || []).map(({ name, mark }) => ({
    name, own: names.has(partyName(name)), mark: mark.trim().toLowerCase().replace(/[.。]/g, '').replace(/\s+/g, ' '),
  }));
  const own = parties.filter((p) => p.own);
  if (!own.length) return { reviewReason: '责任矩阵里没找到我方所在列' };
  const responsible = /^(responsible|r|lead)$/;
  const support = /^(provide req(?:uirements?)?|support|c|comply with req(?:uirements?)?)$/;
  const nil = /^(nil|n\/?a|[-–—]|)$/;
  const others = parties.filter((p) => !p.own && responsible.test(p.mark));
  const ownLead = own.filter((p) => responsible.test(p.mark));
  const ownSupport = own.filter((p) => support.test(p.mark));
  const evidence = (columns: { name: string }[]) => '责任矩阵 · ' + columns.map((p) => p.name + ' 列').join('、');
  if (ownLead.length) return {
    party: 'bidder', evidence: evidence(ownLead),
    tags: others.length ? ['共同负责'] : undefined,
    reason: others.length ? '其他共同负责方：' + others.map((p) => p.name).join('、') : undefined,
  };
  if (ownSupport.length) return {
    party: 'bidder', evidence: evidence(ownSupport), tags: ['配合'], reviewReason: '责任矩阵标明我方配合，需确认配合范围',
  };
  if (own.every((p) => nil.test(p.mark)) && others.length) return {
    party: others.every((p) => /^(principal|owner|company)$/.test(partyName(p.name))) ? 'owner' : 'other',
    evidence: evidence(others), excludedBecause: others.map((p) => p.name).join('、') + ' 负责',
  };
  return { evidence: evidence(own), reviewReason: '责任矩阵里我方责任尚不明确' };
}

function segmentFile(c: Compiled, ex: Extracted, textPages: Extracted['pages'], includeProse: boolean) {
  const ordinary = includeProse ? segment(c, textPages.filter((p) => !p.worksheet)) : { sections: [], clauses: [] };
  const sections = new Map<string, Section>();
  const getSection = (page: number, title: string) => {
    const key = JSON.stringify([page, title]);
    let section = sections.get(key);
    if (!section) {
      section = { title, number: sectionNumber(title), page };
      sections.set(key, section);
    }
    return section;
  };
  const clauses = [...ordinary.clauses];
  for (const p of ex.pages) {
    if (p.worksheet) getSection(p.page, p.worksheet);
    const rows: { row: number; clause: Clause }[] = [];
    if (p.worksheet && includeProse) {
      for (const row of p.rows || []) {
        rows.push({ row: row.row, clause: {
          text: row.text, page: p.page, section: getSection(p.page, row.section || p.worksheet),
          location: p.worksheet + ' · 第 ' + row.row + ' 行',
        } });
      }
    }
    for (const row of p.structuredRows || []) {
      rows.push({ row: row.row, clause: {
        text: row.text, page: p.page, section: getSection(p.page, row.section || p.worksheet || '（文首）'),
        location: row.location, structured: row,
      } });
    }
    clauses.push(...rows.sort((a, b) => a.row - b.row).map(({ clause }) => clause));
  }
  return { clauses, sections: [...ordinary.sections, ...sections.values()] };
}

const ENUM_START = /^\s*(\(?[a-zA-Z]\)|\(?[ivxIVX]{1,4}\)|\(\d{1,2}\)|（\d{1,2}）|\d{1,2}[)、]|[•●▪◆■]\s|-\s|o\s+(?=[A-Z]))/;
const SENTENCE_SPLIT = /(?<=[。；;！？])|(?<=\.)\s+(?=[A-Z(])/u;

function sectionNumber(title: string): string | undefined {
  const m = title.match(/^\s*(?:section|clause|article|chapter|annexure|appendix|part)?\s*([0-9]{1,2}(?:\.[0-9]{1,3}){0,4})\b/i);
  if (m) return m[1];
  const cn = title.match(/^\s*第\s*([一二三四五六七八九十百零〇\d]+)\s*[章节条卷]/);
  return cn ? cn[1] : undefined;
}

function joinLine(a: string, b: string): string {
  if (!a) return b;
  const cjk = /[一-龥，。；：、）]$/.test(a) && /^[一-龥（]/.test(b);
  return a + (cjk ? '' : ' ') + b;
}

export function segment(c: Compiled, pages: { page: number; text: string }[]): { sections: Section[]; clauses: Clause[] } {
  const { clauseMinLength: min, clauseMaxLength: max } = c.rules.options;
  const sections: Section[] = [];
  const clauses: Clause[] = [];
  let section: Section = { title: '（文首）', page: pages[0]?.page ?? 1 };
  let buf = '';
  let bufPage = section.page;
  // 「The Supplier must:」后面跟一串列表项：列表项单看没有主语和情态词，带上这句引导语才判得出强度
  let lead: string | undefined;
  let bufEnum = false;
  const LEAD_CAP = 160;
  // 引导语只带给紧跟着的一串列表项：最多 12 项、换页就停。Term Sheet 里一句「Change in Law means any of the following:」
  // 曾经一路串到后面几十条不相干的条款上（2026-11-12 Bungaban 实测）
  let leadLeft = 0, leadPage = 0;
  const LEAD_ITEMS = 12;
  // 只有带义务语气的才算引导语；「X means any of the following:」是定义，不给后面的条款加主语
  const LEAD_CUE = /\b(must|shall|will|is required|are required|agrees? to|undertakes? to|responsible for|obligations?)\b|须|应|必须|不得|负责|承担/i;
  const DEFINITION = /\b(means|includes?|defined as)\b|是指|系指|定义/i;

  const pushPiece = (text: string, page: number) => {
    const t = text.replace(/\s+/g, ' ').trim();
    if (!t) return;
    const last = clauses[clauses.length - 1];
    if (t.length < min && last && last.section === section && last.text.length + t.length < max) { last.text += ' ' + t; return; }
    if (t.length < min) return;
    clauses.push({ text: t, page, section });
  };
  const flush = () => {
    if (!buf.trim()) { buf = ''; return; }
    const prefix = bufEnum && lead && leadLeft > 0 && bufPage - leadPage <= 1 ? lead + ' ' : '';
    if (prefix) leadLeft--;
    if (buf.length <= max) pushPiece(prefix + buf, bufPage);
    else {
      let cur = '';
      for (const s of buf.split(SENTENCE_SPLIT)) {
        if (cur.length + s.length > max && cur) { pushPiece(prefix + cur, bufPage); cur = ''; }
        cur += s;
      }
      pushPiece(prefix + cur.slice(0, max * 2), bufPage);
    }
    // 普通段落以冒号结尾就是新的引导语；普通段落不以冒号结尾，说明列表结束了
    if (!bufEnum) {
      const tail = buf.trim().split(SENTENCE_SPLIT).pop()!.trim();
      lead = /[:：]$/.test(tail) && LEAD_CUE.test(tail) && !DEFINITION.test(tail) ? tail.slice(-LEAD_CAP) : undefined;
      leadLeft = lead ? LEAD_ITEMS : 0; leadPage = bufPage;
    }
    buf = '';
    bufEnum = false;
  };

  for (const p of pages) {
    for (const raw of p.text.split(/\n/)) {
      // 抽取层已认出的标题（Word 标题样式）直接当章节标题
      const marked = raw.startsWith(HEADING_MARK);
      const line = raw.replace(HEADING_MARK, '').replace(/\s+/g, ' ').trim();
      if (!line) { flush(); continue; }
      if (/^(page\s*)?\d{1,4}(\s*(of|\/)\s*\d{1,4})?$/i.test(line) || /^第\s*\d+\s*页/.test(line)) continue; // 页码行
      if (/(\.{5,}|…{3,}|·{5,})\s*\d{1,4}\s*$/.test(line)) continue; // 目录行（点引导线 + 页码）
      const isHeading = line.length <= 120 && (marked || c.headings.some((h) => h.re.test(line)));
      if (isHeading) {
        flush();
        lead = undefined;
        section = { title: line.slice(0, 90), number: sectionNumber(line), page: p.page };
        sections.push(section);
        bufPage = p.page;
        // 「5.2 违约金按……。」这种带编号的整句既开新章节，本身也是一条条款
        const clauseLike = line.length > 50 || /[。；;]$/.test(line);
        if (!clauseLike) continue;
      }
      if (ENUM_START.test(line)) { flush(); bufPage = p.page; bufEnum = true; }
      if (!buf) bufPage = p.page;
      buf = joinLine(buf, line);
      // 没有句末标点的长段（数据表、图纸文字）也要及时切，否则缓冲区越拼越长，整段耗时会平方增长
      if ((/[。；;]$/.test(line) && buf.length >= min) || buf.length > max * 4) flush();
    }
  }
  flush();
  return { sections, clauses };
}

// ---------- 4 条款打标 ----------
/** 强制项没命中任何分类词时的兜底类别：按所在文件的性质 */
const ROLE_DEFAULT_CATEGORY: Record<FileRole, TenderCategory> = {
  technical_spec: 'technical', drawing: 'technical', boq: 'price',
  notice: 'commercial', itb: 'commercial', contract: 'commercial', amendment: 'commercial', clarification: 'commercial',
  form: 'commercial', integrity: 'commercial', result: 'commercial', reference: 'technical', other: 'commercial',
};
function countHits(re: RegExp, text: string, cap = 3): number {
  re.lastIndex = 0;
  let n = 0;
  while (n < cap && re.exec(text)) n++;
  re.lastIndex = 0;
  return n;
}

export function tagClause(c: Compiled, text: string, sectionTitle: string) {
  const scores = Object.fromEntries([...new Set([...BUILTIN_MODULES, ...c.rules.modules.map((m) => m.id), ...c.categories.map(({ rule }) => normalizeChecklistCategory(rule.category))])].map((id) => [id, 0])) as Record<TenderCategory, number>;
  for (const { rule, kws } of c.categories) {
    let s = 0;
    for (const re of kws) s += countHits(re, text) + countHits(re, sectionTitle, 1);
    scores[normalizeChecklistCategory(rule.category)] += s * rule.weight;
  }
  let strength: Strength | undefined;
  let mandatoryRule: string | undefined;
  for (const { rule, re } of c.mandatory) {
    if (re.test(text) && (!strength || STRENGTH_RANK[rule.strength] > STRENGTH_RANK[strength])) { strength = rule.strength; mandatoryRule = rule.label; }
  }
  const risks = c.risks.filter(({ re }) => re.test(text)).map(({ rule }) => rule);
  let category: TenderCategory | undefined;
  let score = 0;
  for (const [id, points] of Object.entries(scores)) if (points > score) { score = points; category = id; }
  if (!category && risks.length) category = normalizeChecklistCategory(risks[0].category);
  return { scores, score: Math.round(score * 10) / 10, category, strength, mandatoryRule, risks };
}

// ---------- 5 字段 ----------
const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n: number) => String(n).padStart(2, '0');
function normalizeDate(v: string): string {
  let m = v.match(/(\d{4})\s*[-./年]\s*(\d{1,2})\s*[-./月]\s*(\d{1,2})/);
  if (m) return `${m[1]}-${pad(+m[2])}-${pad(+m[3])}`;
  m = v.match(/(\d{1,2})\s*[-./]\s*(\d{1,2})\s*[-./]\s*(\d{4})/);
  if (m) return `${m[3]}-${pad(+m[2])}-${pad(+m[1])}`; // 日在前（印度 / 英式）
  m = v.match(/(\d{1,2})\s*(?:st|nd|rd|th)?\s+([A-Za-z]{3})[a-z]*,?\s+(\d{4})/);
  if (m && MONTHS[m[2].toLowerCase()]) return `${m[3]}-${pad(MONTHS[m[2].toLowerCase()])}-${pad(+m[1])}`;
  m = v.match(/([A-Za-z]{3})[a-z]*\s+(\d{1,2}),\s+(\d{4})/);
  if (m && MONTHS[m[1].toLowerCase()]) return `${m[3]}-${pad(MONTHS[m[1].toLowerCase()])}-${pad(+m[2])}`;
  return v.trim();
}
function normalizeNumber(v: string, unit?: string): string {
  const n = Number((v.match(/\d[\d,]*(?:\.\d+)?/)?.[0] || '').replace(/,/g, ''));
  if (!Number.isFinite(n)) return v.trim();
  let x = n;
  if (/GWh/i.test(v) && unit === 'MWh') x = n * 1000;
  if (/GW(?!h)/i.test(v) && unit === 'MW') x = n * 1000;
  return `${Math.round(x * 1000) / 1000}${unit ? ' ' + unit : ''}`;
}
function normalizeField(rule: TenderRuleSet['fields'][number], v: string): string {
  if (rule.normalize === 'date') return normalizeDate(v);
  if (rule.normalize === 'number') return normalizeNumber(v, rule.unit);
  return v.replace(/\s+/g, ' ').trim().toLowerCase();
}

function extractFields(c: Compiled, file: ParsedFile, pages: { page: number; text: string }[]): FieldHit[] {
  const hits: FieldHit[] = [];
  for (const { rule, re } of c.fields) {
    let perFile = 0;
    for (const p of pages) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(p.text)) && perFile < 60) {
        const value = (m[1] || m[0]).replace(/\s+/g, ' ').trim();
        if (!value) { re.lastIndex++; continue; }
        perFile++;
        const at = m.index;
        hits.push({
          key: rule.key, label: rule.label, value, normalized: normalizeField(rule, value), unit: rule.unit,
          fileId: file.id, fileName: file.name, page: p.page, precedence: file.precedence,
          snippet: p.text.slice(Math.max(0, at - 50), at + m[0].length + 50).replace(/\s+/g, ' ').trim(),
        });
      }
    }
  }
  return hits;
}

function summarizeFields(c: Compiled, hits: FieldHit[]): FieldSummary[] {
  const out: FieldSummary[] = [];
  for (const { rule } of c.fields) {
    const hs = hits.filter((h) => h.key === rule.key);
    if (!hs.length) continue;
    const byVal = new Map<string, { normalized: string; value: string; files: Set<string>; count: number; prec: number }>();
    for (const h of hs) {
      const v = byVal.get(h.normalized) || { normalized: h.normalized, value: h.value, files: new Set<string>(), count: 0, prec: 0 };
      v.files.add(h.fileName); v.count++; v.prec = Math.max(v.prec, h.precedence);
      byVal.set(h.normalized, v);
    }
    const vals = [...byVal.values()].sort((a, b) => b.count - a.count || b.prec - a.prec);
    // 采用值：修订 / 澄清（效力 ≥80）给出的值优先；否则取出现最多的值。
    // 不按「规范 > 正文」取：规范里多是单台设备、单个场站的分项数字，项目总量在正文和应答表里反复出现
    const amended = vals.filter((v) => v.prec >= 80).sort((a, b) => b.prec - a.prec || b.count - a.count);
    const adopted = amended[0] || vals[0];
    const top = vals[0];
    let status: FieldSummary['status'] = 'single';
    if (vals.length > 1) {
      // 采用值来自修订 / 澄清（效力 ≥80），且低效力文件里有别的值 → 原值已被修订
      if (adopted.prec >= 80 && vals.some((v) => v !== adopted && v.prec < adopted.prec)) status = 'overridden';
      // 次多值也反复出现（≥2 次且不少于最多值的 30%）才算矛盾，偶发的分项数字不报
      else if (rule.checkConflict && vals[1].count >= Math.max(2, top.count * 0.3)) status = 'conflict';
      // 其余取值多是分项（单个集装箱、单个场站），不算矛盾，但也不能叫「一致」
      else status = 'multiple';
    } else if (top.files.size > 1) status = 'consistent';
    out.push({
      key: rule.key, label: rule.label, unit: rule.unit, value: adopted.value, source: [...adopted.files][0],
      values: vals.slice(0, 6).map((v) => ({ normalized: v.normalized, value: v.value, files: [...v.files].slice(0, 6) })),
      status,
    });
  }
  return out;
}

// ---------- 修订 / 澄清引用 ----------
const REF_RE = /\b(?:clause|section|article|para(?:graph)?|annexure|appendix|sl\.?\s*no\.?)\s*(?:no\.?\s*)?([0-9]{1,2}(?:\.[0-9]{1,3}){0,4}|[A-Z]{1,3}-?[0-9]{0,2})\b|第\s*([一二三四五六七八九十百零〇\d]+(?:\.\d+)*)\s*[章节条款]|([0-9]{1,2}(?:\.[0-9]{1,3}){1,4})\s*[条款节]/giu;

function findOverrides(
  file: ParsedFile, role: FileRole, pages: { page: number; text: string }[],
  sectionIndex: Map<string, { fileName: string; section: string; page: number }>,
): OverrideLink[] {
  if (role !== 'amendment' && role !== 'clarification') return [];
  const out: OverrideLink[] = [];
  const seen = new Set<string>();
  for (const p of pages) {
    REF_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = REF_RE.exec(p.text)) && out.length < 120) {
      const ref = (m[1] || m[2] || m[3] || '').trim();
      if (!ref || seen.has(ref)) continue;
      seen.add(ref);
      out.push({
        fileId: file.id, fileName: file.name, role, page: p.page, ref: m[0].replace(/\s+/g, ' ').trim(),
        snippet: p.text.slice(Math.max(0, m.index - 40), m.index + 160).replace(/\s+/g, ' ').trim(),
        target: sectionIndex.get(ref),
      });
    }
  }
  return out;
}

// ---------- 主流程 ----------
const titleOf = (t: string) => {
  // 按句切，但太短的头一句（如「No.」「Note:」）继续拼下一句
  let first = '';
  for (const p of t.split(/(?<=[。；;:：])|(?<=\.)\s/u)) { first += (first ? ' ' : '') + p; if (first.length >= 14) break; }
  return first.length > 64 ? first.slice(0, 62) + '…' : first;
};
const addDays = (iso: string, days: number) => {
  const d = new Date(iso + 'T00:00:00Z');
  if (Number.isNaN(d.getTime())) return undefined;
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
};

/** 分解表的统计项：解析和人工改判后都按这里重算。 */
export function itemStats(items: DecompItem[], modules: Pick<TenderRuleSet['modules'][number], 'id'>[] = []) {
  const categoryIds = modules.length ? modules.map(({ id }) => id) : BUILTIN_MODULES;
  const byCategory = Object.fromEntries([...new Set([...categoryIds, ...items.map(({ category }) => category)])].map((id) => [id, 0])) as Record<TenderCategory, number>;
  for (const { category } of items) byCategory[category]++;
  const risks = { high: 0, medium: 0, low: 0 } as Record<Severity, number>;
  for (const it of items) for (const r of it.risks) risks[r.severity]++;
  return { byCategory, risks, mandatory: items.filter((i) => i.strength === 'mandatory' || i.strength === 'prohibited').length };
}
/** 按责任分工规则带出负责、复核和倒排截止；改判换类别时也走这里。 */
export function ownerFields(rules: TenderRuleSet, category: TenderCategory, deadlineIso?: string, item?: ReviewItem) {
  const owner = rules.modules.find((m) => m.id === normalizeChecklistCategory(category))?.defaults;
  return {
    owner: item?.owner ?? owner?.owner ?? 'SLS' as const, reviewer: owner?.reviewer ?? 'BSPD' as const,
    supporters: item?.supporters.length ? item.supporters : owner?.supporters ?? [],
    dueDate: deadlineIso && owner ? addDays(deadlineIso, owner.dueOffsetDays) : undefined,
  };
}
export const deadlineOf = (fields: FieldSummary[]) => {
  const d = fields.find((f) => f.key === 'deadline');
  const iso = d?.values.find((v) => v.value === d.value)?.normalized || '';
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso : undefined;
};
export const titleOfClause = (text: string) => titleOf(text);

type ClauseAssessmentOptions = {
  source?: JudgeSource; key?: string; tag?: ReturnType<typeof tagClause>; keep?: boolean;
  itemHits?: ReturnType<typeof reviewHits>; decision?: RowDecision; location?: string; evidenceContext?: string | null;
};

/** Formal clause assessment, shared by package decomposition and checklist trials. */
export function createTenderClauseAssessor(
  rules: TenderRuleSet, c = compile(rules), reviewById = new Map(rules.items.filter(({ enabled }) => enabled).map((item) => [item.id, item])),
) {
  const moduleIds = new Set(rules.modules.map(({ id }) => id));
  const asModule = (category?: TenderCategory) => category && moduleIds.has(category) ? category : undefined;
  // 模型自拟的风险名去掉空格后和规则库重名的，统一成规则库的名称和处理建议
  const ruleRisk = new Map(rules.risks.map((r) => [r.label.replace(/\s+/g, ''), r]));
  const canonRisk = (x: { label: string; severity: Severity; advice: string }) => {
    const r = ruleRisk.get(x.label.replace(/\s+/g, ''));
    return r ? { label: r.label, severity: x.severity, advice: r.advice || x.advice } : x;
  };
  return (clauseText: string, section: string, verdict?: Verdict, options: ClauseAssessmentOptions = {}) => {
    const {
      source = verdict ? 'model' : undefined, key = clauseKey(clauseText), tag = tagClause(c, clauseText, section),
      keep = Boolean(tag.strength || tag.risks.length), itemHits = reviewHits(c.items, clauseText), decision, location,
      evidenceContext = clauseText,
    } = options;
    const ruleRisks = tag.risks.map(({ label, severity, advice }) => ({ label, severity, advice }));
    const ruleCategory = itemHits[0]?.item.moduleId ?? asModule(tag.category);
    const ruleKeep = keep || (!verdict && itemHits.length > 0);
    const merged: Merged = decision ? {
      include: !decision.excludedBecause,
      excludedBecause: decision.excludedBecause,
      category: verdict?.category || ruleCategory,
      strength: decision.requirementType || decision.tags?.includes('配合') ? 'required' : tag.strength || 'required',
      risks: ruleRisks,
      source: verdict ? source ?? 'rule' : 'rule',
      needsReview: Boolean(decision.reviewReason),
      reviewReasons: decision.reviewReason ? [decision.reviewReason] : [],
      summary: verdict?.summary,
      reason: decision.reason || decision.reviewReason,
    } : source
      ? mergeVerdict({ keep: ruleKeep, category: ruleCategory, strength: tag.strength, risks: ruleRisks }, verdict, rules.judge.minConfidence, source)
      : { include: ruleKeep, category: ruleCategory, strength: tag.strength, risks: ruleRisks, source: 'rule', needsReview: false, reviewReasons: [] };
    if (!merged.include) return { merged, rows: [] };
    const modelRequirements = verdict?.isRequirement ? verdict.requirements?.filter((req) => isExactSourceFragment(req.text, clauseText)) || [] : [];
    const ruleRequirements = !verdict && itemHits.length > 1 ? splitRuleRequirements(c.items, clauseText) : [];
    const matched = modelRequirements.length ? modelRequirements : ruleRequirements;
    const fallback = ruleRequirement(clauseText, itemHits);
    const selectedId = verdict?.reviewItem && reviewById.has(verdict.reviewItem) ? verdict.reviewItem : undefined;
    const requirements = matched.length ? matched : [verdict?.isRequirement && (!decision || selectedId)
      ? { text: clauseText, reviewItem: selectedId, alsoInvolved: verdict.alsoInvolved, missingPoints: verdict.missingPoints }
      : fallback];
    const rejectedModelSplit = verdict?.requirementsRejected ?? 0;
    const incompleteModelSplit = Boolean(verdict?.isRequirement) && (rejectedModelSplit > 0
      || modelRequirements.length < (verdict?.requirements?.length ?? 0));
    const invalidModelSplit = Boolean(verdict?.isRequirement
      && (rejectedModelSplit > 0 || verdict.requirements?.length)
      && !modelRequirements.length);
    const splitAttempted = invalidModelSplit || incompleteModelSplit || matched.some(({ text }) => text !== clauseText);
    const ruleSplit = ruleRequirements.length > 0;
    // 结构化行已有完整规则结论；模型未给出可用拆分时保留该行并标注待复核。
    const guards = splitAttempted && !(decision && invalidModelSplit) && !matched.some(({ text }) => text === clauseText)
      && (invalidModelSplit || tag.strength === 'prohibited' || (!ruleSplit && tag.strength === 'mandatory')
        || incompleteModelSplit || ruleRisks.some((risk) => ruleSplit || risk.severity === 'high'))
      ? omittedRuleGuards(c, clauseText, [...new Set(matched.map(({ text }) => text))], ruleSplit, incompleteModelSplit) : undefined;
    const missing = guards?.missing ?? [];
    const confirmedWholeFallback = invalidModelSplit && verdict?.party === 'bidder' && !decision && selectedId;
    const guardReviewReason = verdict
      ? '模型拆分未覆盖规则判为否决或高风险的原文，请人工核对'
      : '规则拆分未覆盖否决或风险的完整原文，请人工核对';
    const groups = missing.length && !matched.length ? []
      : groupRequirements(requirements.filter(({ text }) => !guards?.superseded.has(text)), reviewById, c.items, selectedId);
    const emissions = [
      ...groups.map((group) => ({ ...group, recovered: undefined })),
      ...missing.map((recovered) => {
        const superseded = modelRequirements.filter((requirement) => {
          const context = guards?.superseded.get(requirement.text);
          return context?.start === recovered.start && context?.end === recovered.end;
        });
        const supersededIds = new Set(superseded.flatMap(({ reviewItem }) => reviewItem && reviewById.has(reviewItem) ? [reviewItem] : []));
        const inferred = recovered.text === clauseText && confirmedWholeFallback
          ? { text: recovered.text, reviewItem: confirmedWholeFallback, alsoInvolved: verdict.alsoInvolved, missingPoints: verdict.missingPoints }
          : recovered.text === clauseText && groups.length && !supersededIds.size ? { text: recovered.text }
            : ruleRequirement(recovered.text, reviewHits(c.items, recovered.text));
        if (!inferred.reviewItem && supersededIds.size === 1) inferred.reviewItem = [...supersededIds][0];
        const equivalent = superseded.filter(({ reviewItem }) => !reviewItem || reviewItem === inferred.reviewItem);
        const [group] = groupRequirements([
          { ...inferred, risks: recovered.risks },
          ...equivalent.map(({ risks }) => ({ ...inferred, risks })),
        ], reviewById, c.items);
        return { ...group, recovered };
      }),
    ];
    const rows = emissions.map(({ text, category, reviewItem, alsoInvolved, missingPoints, strength, risks, values: childValues, redLines: childRedLines, redLineEvidence, recovered }) => {
      const itemKey = recovered && emissions.length > 1 ? key + ':rule:' + recovered.start + ':' + recovered.end
        : emissions.length > 1 ? key + ':req:' + clauseKey((reviewItem?.id || asModule(category) || '') + ':' + text) : key;
      const sourceFragment = text !== clauseText;
      const fragmentTag = sourceFragment || groups.length > 1 || (!decision && modelRequirements.length > 0) || recovered
        ? tagClause(c, text, section) : undefined;
      const fragmentRisks = fragmentTag?.risks.map(({ label, severity, advice }) => ({ label, severity, advice }));
      const fragmentVerdict = !recovered && fragmentTag && verdict && source && !decision
        ? mergeVerdict({ keep: true, strength: fragmentTag.strength, risks: fragmentRisks || [] }, {
          ...verdict,
          party: 'bidder', // 适用方已在条款级确认，子句只复核强度和风险。
          strength: strength ?? (sourceFragment ? undefined : verdict.strength) ?? fragmentTag.strength,
          risks: risks ?? (sourceFragment ? undefined : verdict.risks) ?? fragmentRisks ?? [],
        }, rules.judge.minConfidence, source)
        : undefined;
      if (fragmentVerdict) {
        if (sourceFragment && fragmentTag?.strength === 'mandatory'
          && (!fragmentVerdict.strength || STRENGTH_RANK[fragmentVerdict.strength] < STRENGTH_RANK.mandatory)) {
          fragmentVerdict.strength = 'mandatory';
        }
        // 子句命中的高风险逐项保留，避免其他高风险掩盖规则命中。
        const partyReason = merged.reviewReasons.find((reason) => /模型认为这是.*的责任/.test(reason));
        if (partyReason) {
          fragmentVerdict.reviewReasons.push(partyReason);
          fragmentVerdict.needsReview = true;
        }
        const kept = fragmentVerdict.risks.map(canonRisk);
        const omitted = (fragmentRisks || []).filter((risk) => risk.severity === 'high'
          && !kept.some((entry) => entry.label === risk.label && entry.severity === 'high'));
        if (omitted.length) {
          fragmentVerdict.risks.push(...omitted);
          fragmentVerdict.needsReview = true;
          fragmentVerdict.reviewReasons = [...new Set([...fragmentVerdict.reviewReasons, '规则判为高风险，模型没有标，先保留'])];
        }
      }
      const recoveredStrength = recovered?.prohibited ? 'prohibited'
        : recovered?.requirementStrength ?? (recovered && sourceFragment && fragmentTag?.strength !== 'prohibited' ? fragmentTag?.strength : undefined);
      const reuseWholeVerdict = recovered && !sourceFragment && confirmedWholeFallback;
      const incompleteReview = '模型拆分含无法在原文定位的子项，请核对是否遗漏义务';
      const recoveredReview = recovered?.requirementStrength
        ? '模型拆分未覆盖原文义务，请人工核对'
        : recovered?.incomplete ? incompleteReview : guardReviewReason;
      const m: Merged & { category: TenderCategory } = recovered ? {
        ...(reuseWholeVerdict ? merged : {}),
        include: true,
        category: asModule(reviewItem?.moduleId ?? fragmentTag?.category) || 'unassigned',
        strength: recoveredStrength ?? (reuseWholeVerdict ? merged.strength : undefined),
        risks: reuseWholeVerdict ? [...merged.risks, ...(risks ?? [])] : risks ?? [],
        source: reuseWholeVerdict ? merged.source : 'rule',
        needsReview: true,
        reviewReasons: reuseWholeVerdict ? [...merged.reviewReasons, recoveredReview] : [recoveredReview],
        quote: text,
      } : {
        ...(fragmentVerdict ?? merged),
        category: asModule(reviewItem?.moduleId) || asModule(category ?? merged.category) || 'unassigned',
        strength: fragmentVerdict ? fragmentVerdict.strength
          : fragmentTag && !decision?.requirementType && !decision?.tags?.includes('配合') ? fragmentTag.strength ?? (decision ? 'required' : undefined) : merged.strength,
        risks: fragmentVerdict?.risks ?? fragmentRisks ?? merged.risks,
      };
      if (incompleteModelSplit && (recovered || (guards?.unresolvedSplit ?? true)) && !m.reviewReasons.includes(incompleteReview)) {
        m.needsReview = true;
        m.reviewReasons = [...m.reviewReasons, incompleteReview];
      }
      const dedupe = location || recovered ? itemKey : matched.length
        ? JSON.stringify([text.trim().replace(/\s+/gu, ' ').toLowerCase(), reviewItem?.id || m.category])
        : text.slice(0, 140).toLowerCase().replace(/[^a-z0-9一-龥]/g, '');
      const scopedAssessment = !decision && (!recovered || reuseWholeVerdict)
        && verdict?.isRequirement && verdict.party === 'bidder' && reviewItem;
      const wholeAssessment = scopedAssessment && !sourceFragment && reviewItem.id === selectedId;
      const selectedChild = scopedAssessment && modelRequirements.some((entry) =>
        entry.reviewItem === reviewItem.id && requirementTextKey(entry.text) === requirementTextKey(text));
      const checked = selectedChild ? scopedChecklistEvidence(text, reviewItem, childValues, childRedLines, redLineEvidence, false, evidenceContext)
        : wholeAssessment ? scopedChecklistEvidence(text, reviewItem, verdict.values, verdict.redLines, undefined, true, evidenceContext)
          : undefined;
      // Only the confirmed whole fallback has a scoped assessment for a recovered row.
      const recoveredNumericPending = Boolean(recovered && !checked && !decision
        && reviewItem?.redLines.some(({ compiled }) => compiled?.mode === 'check'));
      const omittedNumericPending = Boolean(source && !verdict && !decision
        && reviewItem?.redLines.some(({ compiled }) => compiled?.mode === 'check'));
      if (recoveredNumericPending) {
        m.reviewReasons = [...m.reviewReasons, '恢复的原文子项缺少可核验的红线数值证据，请人工核对'];
      }
      if (omittedNumericPending) {
        m.needsReview = true;
        m.reviewReasons = [...m.reviewReasons, '模型未返回该条款的红线数值判断，请人工核对'];
      }
      const acceptedValues = checked?.values;
      const redLines = checked?.redLines;
      const baseStrength = m.strength;
      const baseRisks = m.risks.map(canonRisk);
      const pc = programChecks(text, reviewItem, acceptedValues ?? [], rules.guards?.standards || [], redLines);
      const values = acceptedValues;
      if (checked?.reasons.length) {
        m.needsReview = true;
        m.reviewReasons = [...m.reviewReasons, ...checked.reasons];
      }
      if (!decision?.requirementType && !decision?.tags?.includes('配合') && pc.strength && m.strength !== 'prohibited') { m.strength = pc.strength; }
      m.risks = [...m.risks.filter((risk) => !pc.risks.some((check) => check.label === risk.label)), ...pc.risks];
      if (pc.reasons.length) { m.needsReview = true; m.reviewReasons = [...m.reviewReasons, ...pc.reasons]; }

      return {
        ...m, itemKey, dedupe, text, reviewItem, alsoInvolved, missingPoints, values, baseStrength, baseRisks,
        incompleteNumericEvidence: recoveredNumericPending || omittedNumericPending || checked?.complete === false || pc.incompleteNumeric === true,
        risks: [...new Map(m.risks.map(canonRisk).map((x) => [x.label, x])).values()],
        summary: sourceFragment ? undefined : m.summary,
        quote: sourceFragment || invalidModelSplit ? text : m.quote,
        ruleStrength: recovered ? recoveredStrength : fragmentTag ? fragmentTag.strength : tag.strength,
        checks: pc.checks,
      };
    });
    return { merged, rows };
  };
}

export type ParseOptions = { projectType?: TenderProjectType; judge?: JudgeRunner; onProgress?: (p: TenderProgress) => void; onExcluded?: (runId: string, excluded: ExcludedClause[]) => void;
  clauseSources?: ReadonlyMap<string, string>; onClauseSources?: (sources: Map<string, string>) => void;
};

export function parsePackage(rules: TenderRuleSet, packageName: string, files: SourceFile[], source: 'sample' | 'upload', opts: ParseOptions = {}): Promise<TenderParseResult> {
  return withParseStats(() => parsePackageWithStats(rules, packageName, files, source, opts));
}

async function parsePackageWithStats(rules: TenderRuleSet, packageName: string, files: SourceFile[], source: 'sample' | 'upload', opts: ParseOptions): Promise<TenderParseResult> {
  const t0 = Date.now();
  const progress = opts.onProgress || (() => undefined);
  const c = compile(rules);
  const { maxPagesPerFile, minCharsPerPage, minCategoryScore } = rules.options;
  const warnings: string[] = [];
  const modules = rules.modules.map(({ id, name, order }) => ({ id, name, order }));
  const moduleIds = new Set(modules.map(({ id }) => id));
  const asModule = (category?: TenderCategory) => category && moduleIds.has(category) ? category : undefined;

  // 1 抽取
  // 保持先抽散文件的顺序，只跳过路径和内容都一样的重复输入。
  const endExtract = startParsePhase('extract');
  const extracted: Extracted[] = [];
  const dedupe = newDedupe();
  const ordered = [...files].sort((a, b) => Number(extOf(a.name) === 'zip') - Number(extOf(b.name) === 'zip'));
  for (const [i, f] of ordered.entries()) {
    progress({ stage: 'extract', done: i, total: files.length, message: `抽取 ${f.name}` });
    extracted.push(...(await extractFile(f, maxPagesPerFile, minCharsPerPage, dedupe)));
  }

  endExtract();
  const endSplit = startParsePhase('split');

  // 2 角色 + 3 切分
  type Work = { file: ParsedFile; ex: Extracted; extract: boolean; clauses: Clause[]; sections: Section[] };
  const work: Work[] = extracted.map((ex, i) => {
    const r = classifyRole(c, ex);
    const textPages = ex.pages.filter((p) => p.text.replace(/\s/g, '').length >= minCharsPerPage);
    const seg = segmentFile(c, ex, textPages, r.extract);
    const file: ParsedFile = {
      id: `F${String(i + 1).padStart(2, '0')}`, name: ex.name, path: ex.path, ext: ex.ext, size: ex.size,
      status: ex.status, note: ex.note, pages: ex.totalPages, textPages: textPages.length,
      chars: textPages.reduce((s, p) => s + p.text.length, 0),
      role: r.role, roleLabel: r.label, roleScore: r.score, precedence: r.precedence,
      sections: seg.sections.length, clauses: seg.clauses.length,
    };
    return { file, ex, extract: r.extract, clauses: seg.clauses, sections: seg.sections };
  });

  // 章节索引：给修订 / 澄清回指原条款用（只收正文类文件）
  const sectionIndex = new Map<string, { fileName: string; section: string; page: number }>();
  for (const w of [...work].sort((a, b) => a.file.precedence - b.file.precedence)) {
    if (w.file.role === 'amendment' || w.file.role === 'clarification') continue;
    for (const s of w.sections) if (s.number && !sectionIndex.has(s.number)) sectionIndex.set(s.number, { fileName: w.file.name, section: s.title, page: s.page });
  }

  // 5 字段与修订引用
  const fieldHits: FieldHit[] = [];
  let overrides: OverrideLink[] = [];
  for (const w of work) {
    const pages = w.ex.pages.filter((p) => p.text.trim());
    // 图纸、报价表、参考资料只登记：里面的数字多是分项参数，取关键字段会把采用值带偏
    if (w.extract) fieldHits.push(...extractFields(c, w.file, pages));
    overrides.push(...findOverrides(w.file, w.file.role, pages, sectionIndex));
  }
  if (overrides.length > MAX_OVERRIDES) { warnings.push(`修订 / 澄清引用 ${overrides.length} 处，只展示前 ${MAX_OVERRIDES} 处`); overrides = overrides.slice(0, MAX_OVERRIDES); }
  const fields = summarizeFields(c, fieldHits);
  const amendedSections = new Set(overrides.filter((o) => o.target).map((o) => `${o.target!.fileName}::${o.target!.section}`));

  // 4 条款打标 → 拆标分解表
  const deadlineIso = deadlineOf(fields);
  const rows = work.flatMap((w) => w.clauses.map((cl) => {
    const decision = cl.structured && decideStructured(cl.structured, rules.bidderAliases ?? DEFAULT_BIDDER_ALIASES);
    const raw = tagClause(c, cl.text, cl.section.title);
    // 强制和否决不能因为没命中分类词就丢（如「The Proposal must be submitted via Aconex」），按文件类型给个默认类别
    const hard = raw.strength === 'mandatory' || raw.strength === 'prohibited';
    const tag = { ...raw, category: raw.category || (hard ? ROLE_DEFAULT_CATEGORY[w.file.role] : undefined) };
    const strong = hard || tag.strength === 'required';
    const keep = tag.risks.length > 0 || hard || (strong && tag.score >= minCategoryScore) || (w.file.role === 'clarification' && tag.score >= minCategoryScore);
    const itemHits = reviewHits(c.items, cl.text);
    return { w, cl, tag, keep, itemHits, decision,
      clauseKey: clauseKey(cl.location ? JSON.stringify([w.file.path, cl.location, cl.text]) : cl.text) };
  }));
  // 已使用过的原始键始终保留给原来源。首次出现时按路径决定归属，避免受上传顺序影响。
  const firstSourceByClause = new Map<string, string>();
  for (const { w, clauseKey: key } of rows) {
    const path = w.file.path;
    const previous = opts.clauseSources?.get(key);
    const first = firstSourceByClause.get(key);
    if (previous !== undefined) firstSourceByClause.set(key, previous);
    else if (first === undefined || path < first) firstSourceByClause.set(key, path);
  }
  opts.onClauseSources?.(firstSourceByClause);
  for (const row of rows) {
    const path = row.w.file.path;
    if (firstSourceByClause.get(row.clauseKey) !== path) row.clauseKey = clauseKey(row.clauseKey, path);
  }
  // 候选比规则的进表条件宽得多：有任何信号就交给模型，规则不再替人把条款删掉
  const candidates: Candidate[] = opts.judge ? rows.filter((r) => !r.decision?.excludedBecause && (r.decision || r.tag.strength || r.tag.risks.length || r.tag.score > 0 || r.itemHits.length)).map((r) => ({
    key: r.clauseKey, matchOnly: Boolean(r.decision), text: r.cl.text.slice(0, CLAUSE_TEXT_CAP), section: r.cl.section.title, fileName: r.w.file.name, fileRole: r.w.file.role,
    hint: { category: asModule(r.tag.category) || r.itemHits[0]?.item.moduleId, strength: r.tag.strength, risks: r.tag.risks.map((x) => x.label), items: r.itemHits.length ? r.itemHits.map(({ item }) => item.id) : undefined },
  })) : [];
  const riskLabels = rules.risks.filter((r) => r.enabled).map((r) => r.label);
  const reviewItems = (rules.items || []).filter((i) => i.enabled);
  const reviewById = new Map(reviewItems.map((item) => [item.id, item]));
  endSplit();
  const judgeRunner = opts.judge;
  const outcome: JudgeOutcome | undefined = judgeRunner && candidates.length
    ? await measureParsePhase('judge', () => judgeRunner(candidates, rules.judge, progress, riskLabels, reviewItems, modules))
    : undefined;
  progress({ stage: 'summary', done: 0, total: 1, message: '生成拆标分解表' });

  const seen = new Set<string>();
  const excluded: ExcludedClause[] = [];
  const items: DecompItem[] = [];
  const numericEvidence = new Map<DecompItem, { values: ReturnType<typeof scopedChecklistEvidence>['values'] | undefined; incompleteNumericEvidence: boolean }>();
  const assessClause = createTenderClauseAssessor(rules, c, reviewById);
  for (const { w, cl, tag, keep, itemHits, decision, clauseKey: key } of rows) {
    const verdict = outcome?.verdicts.get(key);

    const sourceDetails = { location: cl.location, party: decision?.party, evidence: decision?.evidence, tags: decision?.tags };
    const assessment = assessClause(cl.text, cl.section.title, verdict, { source: outcome?.source, key, tag, keep, itemHits, decision, location: cl.location });
    const { merged } = assessment;
    if (verdict && assessment.rows.some(({ incompleteNumericEvidence }) => incompleteNumericEvidence)) {
      outcome?.invalidateCachedVerdict?.(key);
    }
    if (!merged.include) {
      // 有信号但没进表的都留下来，人才能看到漏了什么；完全没信号的是封面、目录这类，不存
      const reason = merged.excludedBecause || (tag.strength || tag.risks.length || tag.score > 0 ? '规则没有选中' : '');
      if (reason) excluded.push({ ...sourceDetails, clauseKey: key, text: cl.text.slice(0, CLAUSE_TEXT_CAP), sourceClause: cl.text.length > CLAUSE_TEXT_CAP ? cl.text : undefined, fileId: w.file.id, fileName: w.file.name, fileRole: w.file.role, section: cl.section.title, page: cl.page, reason, score: tag.score, amended: amendedSections.has(`${w.file.name}::${cl.section.title}`), ruleCategory: tag.category, ruleStrength: tag.strength });
      continue;
    }
    for (const row of assessment.rows) {
      const identity = JSON.stringify([w.file.path, row.dedupe]);
      if (seen.has(identity)) continue;
      seen.add(identity);
      const applicability = row.reviewItem?.applicability;
      const applicable = opts.projectType && applicability?.length && !applicability.includes('全部')
        ? applicability.includes(opts.projectType) : undefined;
      items.push({
        ...sourceDetails, requirementType: decision?.requirementType, id: '', no: 0, category: row.category, title: titleOf(row.text), text: row.text.slice(0, CLAUSE_TEXT_CAP),
        sourceClause: row.text !== cl.text || row.text.length > CLAUSE_TEXT_CAP ? cl.text : undefined,
        strength: row.strength, risks: row.risks,
        fileId: w.file.id, fileName: w.file.name, fileRole: w.file.role, section: cl.section.title, page: cl.page,
        ...ownerFields(rules, row.category, deadlineIso, row.reviewItem),
        score: tag.score, amended: amendedSections.has(`${w.file.name}::${cl.section.title}`),
        clauseKey: row.itemKey, source: row.source, summary: row.summary,
        quote: row.quote, reason: row.reason, confidence: row.confidence,
        baseStrength: row.baseStrength, baseRisks: row.baseRisks,
        incompleteNumericEvidence: row.incompleteNumericEvidence || undefined,
        needsReview: row.needsReview || undefined, reviewReasons: row.reviewReasons.length ? row.reviewReasons : undefined,
        ruleCategory: tag.category, ruleStrength: row.ruleStrength,
        reviewItem: row.reviewItem?.id, applicable, alsoInvolved: row.alsoInvolved.length ? row.alsoInvolved : undefined, checks: row.checks.length ? row.checks : undefined,
        firstRound: row.reviewItem?.firstRound, missingPoints: row.missingPoints,
      });
      if (row.values || row.incompleteNumericEvidence) numericEvidence.set(items[items.length - 1], { values: row.values, incompleteNumericEvidence: row.incompleteNumericEvidence });
    }
  }
  if (outcome) missingChecks(items.filter((it) => numericEvidence.has(it)).map((it) => ({
    reviewItem: it.reviewItem, strength: it.strength, ...numericEvidence.get(it),
    mark: (r) => {
      if (r.strength && !it.requirementType && !it.tags?.includes('配合')) it.strength = r.strength;
      it.risks = [...it.risks.filter((risk) => !r.risks.some((check) => check.label === risk.label)), ...r.risks];
      it.checks = [...(it.checks || []), ...r.checks];
      it.needsReview = true; it.reviewReasons = [...(it.reviewReasons || []), ...r.reasons];
    },
  })), reviewItems);
  items.forEach((it, i) => {
    it.no = i + 1;
    it.id = `R${String(i + 1).padStart(4, '0')}`;
    it.riskBase = baseRisk(it, it.reviewItem ? reviewById.get(it.reviewItem)?.defaultLevel : undefined);
    it.riskLevel = it.riskBase;
  });

  if (!deadlineIso) warnings.push('没有识别到投标截止时间，分解表的倒排截止日留空');

  const parsed = work.map((w) => w.file);
  const { byCategory, risks, mandatory } = itemStats(items, rules.modules);
  const judge: JudgeSummary = outcome ? {
    mode: outcome.source, model: outcome.model, candidates: new Set(candidates.map((x) => x.key)).size, batches: outcome.batches, failedBatches: outcome.failedBatches,
    cached: outcome.cached, unverified: items.filter((i) => i.source === 'rule').length, excluded: excluded.length, needsReview: items.filter((i) => i.needsReview).length, note: outcome.note,
  } : { mode: 'rule', candidates: 0, batches: 0, failedBatches: 0, cached: 0, unverified: items.length, excluded: excluded.length, needsReview: items.filter((i) => i.needsReview).length };
  if (outcome?.note) warnings.push(outcome.note);
  const id = uid('tender');
  if (excluded.length) opts.onExcluded?.(id, excluded);
  // 应答表目录行「Schedule 10 | Commercial Departures | …」就是要交付的清单
  const schedules = [...new Set(work.filter((w) => w.extract && w.file.role === 'form').flatMap((w) => w.ex.pages.flatMap((p) =>
    [...p.text.matchAll(/^\s*(Schedule\s+[0-9]{1,2}[A-Z]?)\s*\|\s*([^|\n]{3,60})/gim)].map((m) => `${m[1]} ${m[2].trim()}`))))].slice(0, 40);
  return {
    id, packageName, source, createdAt: now(), durationMs: Date.now() - t0, ruleVersion: rules.version, judge, schedules,
    files: parsed, fields, overrides, items, modules,
    stats: {
      files: parsed.length, pages: parsed.reduce((s, f) => s + f.pages, 0),
      scannedFiles: parsed.filter((f) => f.status === 'scanned').length,
      unsupportedFiles: parsed.filter((f) => f.status === 'unsupported' || f.status === 'error').length,
      items: items.length, mandatory,
      risks, byCategory, conflicts: fields.filter((f) => f.status === 'conflict').length,
    },
    warnings, truncated: false, duplicateFiles: dedupe.skipped,
    reviewItems: reviewItems.map((i) => ({ id: i.id, name: i.name, category: i.moduleId, owner: i.owner })),
  };
}

/** 规则试跑：对一段文字走 3、4、5 步，返回每条条款的命中明细（不落库）。 */
export function previewText(rules: TenderRuleSet, text: string): { clauses: RulePreviewClause[]; sections: string[] } {
  const c = compile(rules);
  const pages = [{ page: 1, text }];
  const { sections, clauses } = segment(c, pages);
  const fieldRules = c.fields;
  return {
    sections: sections.map((s) => s.title),
    clauses: clauses.slice(0, 200).map((cl) => {
      const tag = tagClause(c, cl.text, cl.section.title);
      const fields: { label: string; value: string }[] = [];
      for (const { rule, re } of fieldRules) {
        re.lastIndex = 0;
        const m = re.exec(cl.text);
        if (m) fields.push({ label: rule.label, value: (m[1] || m[0]).trim() });
      }
      return {
        text: cl.text, section: cl.section.title, category: tag.category, score: tag.score, scores: tag.scores,
        strength: tag.strength, mandatoryRule: tag.mandatoryRule, risks: tag.risks.map((r) => r.label), fields,
      };
    }),
  };
}
