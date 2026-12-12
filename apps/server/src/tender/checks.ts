import { isExactSourceFragment, type Verdict } from './judge.ts';
import type { RiskLevel, ReviewItem, Severity, StandardEntry, Strength } from '../../../../packages/contracts/tender.ts';

/**
 * 程序兜底：有确定答案的事不交给 AI 判。
 * - 审查项的数值红线：AI 只负责把数抽出来（values），程序和阈值比较。
 * - 标准与资质库：条款里出现的标准号和我方证书比对。
 * 命中红线的结论以程序为准，并标待确认，交人核对。
 */
type Value = NonNullable<Verdict['values']>[number];
type RedLineEvidence = NonNullable<NonNullable<Verdict['requirements']>[number]['redLineEvidence']>;
export type CheckResult = {
  strength?: Strength;
  risks: { label: string; severity: Severity; advice: string }[];
  reasons: string[];
  checks: { label: string; hit: boolean; level?: RiskLevel; detail: string }[];
  /** 有数值因字段归属或原文边界无法确认，需要人工复核 */
  incompleteNumeric?: boolean;
};

const LEVEL_LABEL: Record<RiskLevel, string> = { veto: '否决', high: '高风险', medium: '中风险', low: '低风险' };
/** 数值名比对：去掉空格和括号里的单位说明，AI 写法略有出入也能对上 */
const norm = (s: string) => s.replace(/[\s（）()]/g, '').replace(/[%％]/g, '').toLowerCase();
const sameField = (a: string, b: string) => { const x = norm(a), y = norm(b); return Boolean(x && y && (x === y || x.includes(y) || y.includes(x))); };
/** 标准号比对：去掉空格、斜杠、连字符，UL9540A / UL 9540A / UL-9540A 视为同一个 */
const code = (s: string) => s.replace(/[\s/\-_.]/g, '').toLowerCase();

type NumericRule = Extract<NonNullable<ReviewItem['redLines'][number]['compiled']>, { mode: 'check' }>;
const numericRulesOf = (item: ReviewItem) => item.redLines.flatMap(({ compiled }) => compiled?.mode === 'check' ? [compiled] : []);
const numericFieldsOf = (rules: NumericRule[]) => [...new Set(rules.map(({ field }) => field))];

/** 精确同名优先；只有唯一一个模糊候选时才绑定，多个模糊候选必须交人核对。 */
function bindField(entry: string, fields: readonly string[]): { field?: string; ambiguous?: boolean } {
  const exact = fields.filter((field) => norm(field) === norm(entry));
  if (exact.length === 1) return { field: exact[0] };
  if (exact.length > 1) return { ambiguous: true };
  const fuzzy = fields.filter((field) => sameField(entry, field));
  if (fuzzy.length === 1) return { field: fuzzy[0] };
  if (fuzzy.length > 1) return { ambiguous: true };
  return {};
}
function bindNumericField(entry: string, rules: NumericRule[]) {
  const binding = bindField(entry, numericFieldsOf(rules));
  return { rule: binding.field ? rules.find((rule) => rule.field === binding.field) : undefined, ambiguous: binding.ambiguous };
}

/** 数值名里括号中的单位，如「质保期（年）」→ 年 */
const unitOf = (field: string) => (field.match(/[（(]([^（）()]*)[）)]\s*$/)?.[1] || '').replace(/^占合同价\s*/, '').trim();
/** 时间单位统一成天再换算；百分比只认 %；单位都没写时原样比较 */
const DAYS: Record<string, number> = { 天: 1, 日: 1, day: 1, days: 1, d: 1, 周: 7, 星期: 7, week: 7, weeks: 7, 月: 30.4, 个月: 30.4, month: 30.4, months: 30.4, 年: 365, year: 365, years: 365, yr: 365, yrs: 365 };
function convert(value: number, from: string, to: string): number | null {
  const f = from.trim().toLowerCase(), g = to.trim().toLowerCase();
  if (!f || !g || f === g) return value;
  if (DAYS[f] && DAYS[g]) return Math.round((value * DAYS[f]) / DAYS[g] * 100) / 100;
  if (/%|％|percent/.test(f) && /%|％/.test(g)) return value;
  return null;
}

export function matchingStandards(text: string, standards: StandardEntry[]): StandardEntry[] {
  const normalized = code(text);
  return standards.filter(standard => normalized.includes(code(standard.code)));
}

// 原样核对带单位的数值，接受半角、全角、千分位和两种常见小数写法。
const exponentSpace = String.raw`\s*`;
const exponentSign = '[-+−‐‑‒–—]';
const scientificSuffix = String.raw`(?:${exponentSpace}e|${exponentSpace}[×x*·⋅]${exponentSpace}10${exponentSpace}(?:\^|\*\*))${exponentSpace}(?:${exponentSign}${exponentSpace})?\d+`;
const decimalNumber = String.raw`(?:\d{1,3}(?: \d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)*|[.,]\d+)`;
// 科学计数法按完整记号识别，避免从中截出尾数、底数或指数再比较。
const sourceNumber = new RegExp(String.raw`(?<![a-z\d])[-+−]?${decimalNumber}(?:${scientificSuffix})?(?!\d|[.,]\d)`, 'gu');
function supportedNumber(value: number, token: string) {
  const literal = token.replace(/\s/g, '').replace(/^−/u, '-');
  if (/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/u.test(literal)) return Number(literal) === value;
  if (/^[+-]?0,\d+$/u.test(literal)) return Number(literal.replace(',', '.')) === value;
  if (/^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/u.test(literal)) return Number(literal.replace(/,/g, '')) === value;
  if (/^[+-]?\d{1,3}(?:\.\d{3})+,\d+$/u.test(literal)) return Number(literal.replace(/\./g, '').replace(',', '.')) === value;
  if (/^[+-]?\d+,\d{1,2}$/u.test(literal)) return Number(literal.replace(',', '.')) === value;
  return false;
}

/** 数值必须是完整原文里的一个完整数字：不能从 12 年截出 2 年，也不能把 1/2 或 2–3 当成单一值。 */
function numericTokenIsStandalone(text: string, start: number, end: number, range: { before: RegExp; after: RegExp }): boolean {
  const before = text.slice(0, start), after = text.slice(end);
  const beforeTrim = before.trimEnd(), afterTrim = after.trimStart();
  const previous = text[start - 1] ?? '', next = text[end] ?? '';
  const previousNonSpace = beforeTrim.slice(-1), nextNonSpace = afterTrim.slice(0, 1);
  if (/\d/u.test(previous) || /\d/u.test(next)) return false;
  if (/[.,，]/u.test(previous) && /\d/u.test(text[start - 2] ?? '')) return false;
  if (/[.,，]/u.test(next) && /\d/u.test(text[end + 1] ?? '')) return false;
  // 千分位空格 / 空格分隔的更大数字，如「1 500 年」
  if (before.length !== beforeTrim.length && /\d/u.test(previousNonSpace)) return false;
  if (after.length !== afterTrim.length && /\d/u.test(nextNonSpace)) return false;
  // NFKC 展开的 Unicode 分数使用 ⁄；两端都不能作为独立数值。
  if (/[\/⁄∕]/u.test(previousNonSpace) || /[\/⁄∕]/u.test(nextNonSpace)) return false;
  const startWithDash = /[-−]/u.test(text[start]) ? start + 1 : start;
  if (range.before.test(text.slice(0, startWithDash)) || range.after.test(after)) return false;
  return true;
}

function occurrencesOf(haystack: string, needle: string) {
  const out: number[] = [];
  if (!needle) return out;
  for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + 1)) out.push(at);
  return out;
}

// 复合时长的两端都必须结合整条原文核对，包括引文或子项刚好在单位处截断的情况。
const durationUnit = '(?:个月|星期|年|月|周|天|日|(?:years?|yrs?|months?|weeks?|days?|d)(?![a-z]))';
const chineseNumber = String.raw`[〇零一二两三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟]+(?:点[〇零一二两三四五六七八九]+)?`;
const durationNumber = String.raw`(?:\d+(?:[.,]\d+)?|[.,]\d+|${chineseNumber})`;
const durationPart = String.raw`${durationNumber}\s*[-‐‑]?\s*${durationUnit}`;
const durationJoin = String.raw`\s*(?:零|又|加|[,&+]|\band\b)?\s*`;
const priorDuration = new RegExp(durationPart + durationJoin + '$', 'u');
const followingDuration = new RegExp('^' + durationJoin + durationPart, 'u');
// 「半」后需要有词界、时长单位或常见的期限用语，避免识别成「半导体」之类的下一词。
const followingHalf = /^\s*(?:(?:零|又|加)\s*)?半(?=$|[^\p{L}\p{N}]|个月|星期|年|月|周|天|日|的|内|后|起|止|以上|以下|质保|保修|期限|期间)|^\s*(?:(?:and\b|&)\s*)?(?:a\s+)?half\b/u;

function containsValue(evidence: string, value: number, unit: string, sourceText = evidence, requireUnique = false, scopeText = sourceText) {
  const normalize = (text: string) => text.replace(/10(?=[⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺])/gu, '10^').normalize('NFKC').toLowerCase();
  const normalized = normalize(evidence);
  const source = normalize(sourceText);
  const expectedUnit = unit.normalize('NFKC').trim().toLowerCase();
  const escapedUnit = expectedUnit.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const rangeUnits = [escapedUnit, ...Object.keys(DAYS), '%', 'percent'].filter(Boolean)
    .map((rangeUnit) => /[a-z]$/u.test(rangeUnit) ? rangeUnit + '(?![a-z])' : rangeUnit).join('|');
  const optionalUnit = String.raw`(?:(?:${rangeUnits})\s*)?`;
  const connector = '(?:至|到|[-−‐‑‒–—~〜]|\\bto\\b|\\band\\b)';
  // 中文端点需要单位或词界，避免把「到一级账户」「到半导体设备」识别成范围。
  const chineseEndpoint = String.raw`(?:${chineseNumber}|半)(?=\s*(?:${rangeUnits}|$|[^\s\p{L}\p{N}]|之间|以内|以上|以下))`;
  const range = {
    before: new RegExp(String.raw`(?:\d|${chineseNumber}|半)\s*${optionalUnit}${connector}\s*$`, 'u'),
    after: new RegExp(String.raw`^\s*${optionalUnit}${connector}\s*(?:[-+−]?(?:[.,])?\d|${chineseEndpoint})`, 'u'),
  };
  const scope = normalize(scopeText);
  const scopeStarts = scopeText === sourceText ? [0] : occurrencesOf(source, scope);
  if (scopeStarts.length !== 1) return false;
  const starts = occurrencesOf(scope, normalized).map((offset) => scopeStarts[0] + offset);
  if (starts.length !== 1) return false;
  const tokens = [...source.matchAll(sourceNumber)].flatMap((match) => {
    const start = match.index!;
    const end = start + match[0].length;
    const suffix = source.slice(end).trimStart();
    if (!suffix.startsWith(expectedUnit) || (/[a-z]$/u.test(expectedUnit) && /^[a-z]/u.test(suffix.slice(expectedUnit.length)))) return [];
    const unitEnd = expectedUnit ? source.length - suffix.length + expectedUnit.length : end;
    return [{ token: match[0], start, end, unitEnd }];
  });
  if (requireUnique && tokens.length !== 1) return false;
  return tokens.some(({ token, start, end, unitEnd }) =>
    supportedNumber(value, token) && numericTokenIsStandalone(source, start, end, range)
    && !(Object.hasOwn(DAYS, expectedUnit) && (priorDuration.test(source.slice(0, start))
      || followingDuration.test(source.slice(unitEnd)) || followingHalf.test(source.slice(unitEnd))))
    && starts.some((evidenceStart) => evidenceStart <= start && evidenceStart + normalized.length >= unitEnd));
}

/** 子项数字须有原文证据；旧版整条判定只在原文中有唯一同单位数值时补足依据。 */
export function scopedChecklistEvidence(text: string, item: ReviewItem, values: Verdict['values'], redLines: string[] | undefined, evidence: RedLineEvidence | undefined, legacyWhole = false, sourceClause: string | null = text) {
  const reasons: string[] = [];
  const numericRules = numericRulesOf(item);
  const fields = new Map<string, Value>();
  const conflicts = new Set<string>();
  for (const entry of values || []) {
    const binding = bindNumericField(entry.field, numericRules);
    if (binding.ambiguous) {
      reasons.push(`「${entry.field}」无法唯一匹配到当前审查项的数值字段，未比较`);
      continue;
    }
    const field = binding.rule;
    if (!field) {
      if (numericRules.length) reasons.push(`「${entry.field}」不是当前审查项所需的数值字段，未比较`);
      continue;
    }
    const comparisonUnit = field.unit || unitOf(field.field);
    const unit = entry.unit?.trim() || comparisonUnit;
    const quote = entry.evidence ?? (legacyWhole ? text : undefined);
    if (typeof entry.value !== 'number' || !quote || !isExactSourceFragment(quote, text)
      || sourceClause === null || !containsValue(quote, entry.value, unit, sourceClause, !entry.evidence, text) || convert(entry.value, unit, comparisonUnit) === null) {
      reasons.push(`「${field.field}」的数值或单位缺少可核对的原文依据，未比较`);
      continue;
    }
    const previous = fields.get(field.field);
    if (previous && (previous.value !== entry.value || previous.unit !== unit)) {
      conflicts.add(field.field);
      reasons.push(`「${field.field}」有互相冲突的子项数值，未比较`);
    } else {
      fields.set(field.field, { ...entry, field: field.field, unit });
    }
  }
  const complete = !numericRules.length || (Array.isArray(values) && !reasons.length);
  if (!complete && !reasons.length) {
    const subject = legacyWhole ? '整条数值' : '子项数值';
    reasons.push(`${subject}${values === null ? '格式无效' : '未返回'}，无法确认是否缺少数值，请人工核对`);
  }

  const matched = legacyWhole ? redLines ?? [] : (redLines || []).filter((id) => {
    const line = item.redLines.find((candidate) => candidate.id === id && candidate.compiled?.mode !== 'check');
    if (!line) return false;
    const supported = evidence?.some((entry) => entry.id === id && typeof entry.evidence === 'string'
      && isExactSourceFragment(entry.evidence, text) && /\p{L}{2}/u.test(entry.evidence) && entry.evidence.trim() !== id);
    if (!supported) reasons.push(`「${line.text}」缺少可核对的语义红线原文依据，未采纳`);
    return supported;
  });
  return { values: [...fields].filter(([field]) => !conflicts.has(field)).map(([, value]) => value), redLines: matched, complete, reasons: [...new Set(reasons)] };
}

export function programChecks(text: string, item: ReviewItem | undefined, values: Value[], standards: StandardEntry[], matchedRedLines: string[] = []): CheckResult {
  const out: CheckResult = { risks: [], reasons: [], checks: [] };
  const numericRules = item ? numericRulesOf(item) : [];
  const ambiguous = new Set<string>();
  for (const entry of values) if (bindNumericField(entry.field, numericRules).ambiguous) ambiguous.add(entry.field);
  if (ambiguous.size) {
    out.incompleteNumeric = true;
    out.reasons.push(`数值字段「${[...ambiguous].join('、')}」无法唯一匹配，未比较，请人工核对`);
  }
  const raise = (level: RiskLevel, label: string, detail: string) => {
    out.checks.push({ label, hit: true, level, detail });
    if (level === 'veto') out.strength = 'prohibited';
    else out.risks.push({ label, severity: level, advice: `程序校验：${detail}，请人工核对` });
    out.reasons.push(`程序校验：${detail}`);
  };

  for (const line of item?.redLines || []) {
    const c = line.compiled;
    if (c?.mode !== 'check') {
      if (matchedRedLines.includes(line.id)) raise(line.level, line.text, line.text);
      continue;
    }
    // 「没找到」要看整个审查项的所有条款，在 missingChecks 里统一判
    if (c.op === 'missing') continue;
    const raw = values.find((x) => typeof x.value === 'number' && bindNumericField(x.field, numericRules).rule?.field === c.field);
    if (!raw || typeof c.value !== 'number') continue;
    // AI 按原文单位抽数（不换算），程序换成校验要求的单位；换不了的不比，免得「24 个月」被当成 24 年
    const unit = c.unit || unitOf(c.field);
    if (raw.evidence && !containsValue(raw.evidence, raw.value as number, raw.unit || unit, text)) {
      out.incompleteNumeric = true;
      out.reasons.push(`「${c.field}」的数值依据不在完整原文的数字边界内，未比较，请人工核对`);
      continue;
    }
    const n = convert(raw.value as number, raw.unit || '', unit);
    if (n === null) { out.checks.push({ label: `${item!.name}：${c.field}`, hit: false, detail: `抽到 ${raw.value}${raw.unit || ''}，单位和「${c.field}」对不上，未比较` }); continue; }
    const t = c.value;
    const hit = c.op === '>' ? n > t : c.op === '>=' ? n >= t : c.op === '<' ? n < t : n <= t;
    const detail = `${c.field} ${n}${unit} ${c.op} ${t}${unit}`;
    if (hit) raise(line.level, `${item!.name}：${c.field} ${n}${unit}`, `${detail} → ${LEVEL_LABEL[line.level]}`);
    else out.checks.push({ label: `${item!.name}：${c.field} ${n}${unit}`, hit: false, detail: `${c.field} ${n}${unit}，未触碰红线（${c.op} ${t}${unit}）` });
  }

  for (const s of matchingStandards(text, standards)) {
    if (s.status === 'have') { out.checks.push({ label: `资质：${s.code}`, hit: false, detail: `我方已有${s.expires ? `，有效期至 ${s.expires}` : ''}` }); continue; }
    const why = s.status === 'missing' ? '我方没有' : `版本不符${s.note ? `（${s.note}）` : ''}`;
    raise('high', `资质缺口：${s.code}`, `标书要求 ${s.code}，${why}`);
  }
  return out;
}

/**
 * 「没找到某个数值」按审查项整体判：这一项的所有条款里都没抽到，才在它最重要的那条上标出来。
 * 只在模型判断过时做（没有模型就没有抽数，不能说没找到）。
 */
export function missingChecks(items: { reviewItem?: string; strength?: Strength; values?: Value[]; incompleteNumericEvidence?: boolean; mark: (r: CheckResult) => void }[], reviewItems: ReviewItem[]) {
  const rank = { prohibited: 4, mandatory: 3, required: 2, recommended: 1 } as const;
  for (const ri of reviewItems) {
    const mine = items.filter((i) => i.reviewItem === ri.id);
    if (!mine.length || mine.some((i) => i.incompleteNumericEvidence)) continue;
    const numericFields = numericFieldsOf(numericRulesOf(ri));
    for (const line of ri.redLines) {
      const c = line.compiled;
      if (c?.mode !== 'check' || c.op !== 'missing') continue;
      const present = mine.some((i) => (i.values || []).some((v) => {
        const binding = bindField(v.field, numericFields);
        return !binding.ambiguous && binding.field === c.field && typeof v.value === 'number';
      }));
      if (present) continue;
      const top = [...mine].sort((a, b) => (rank[b.strength || 'recommended'] || 0) - (rank[a.strength || 'recommended'] || 0))[0];
      const detail = `整个「${ri.name}」都没有写明${c.field} → ${LEVEL_LABEL[line.level]}`;
      top.mark({ strength: line.level === 'veto' ? 'prohibited' : undefined, risks: line.level === 'veto' ? [] : [{ label: `${ri.name}：未写明${c.field}`, severity: line.level, advice: `程序校验：${detail}，请人工核对` }], reasons: [`程序校验：${detail}`], checks: [{ label: `${ri.name}：缺少${c.field}`, hit: true, level: line.level, detail }] });
    }
  }
}
