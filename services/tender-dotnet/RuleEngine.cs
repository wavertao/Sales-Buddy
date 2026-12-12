using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace TenderDotnet;

public sealed record AnalysisResult(IReadOnlyList<RuleFile> Files, IReadOnlyList<RuleItem> Items,
    IReadOnlyList<RuleExcluded> Excluded, IReadOnlyList<RuleCandidate> Candidates);
public sealed record RuleSection(string Title, string? Number, int Page);
public sealed record RuleFile(string Id, string Name, string Path, string Status, int Pages, int TextPages,
    int Chars, string Role, string RoleLabel, int RoleScore, int Precedence, bool Extract,
    int Clauses, IReadOnlyList<RuleSection> Sections);
public sealed record RuleCandidate(string Key, bool MatchOnly, string Text, string Section, string FileName,
    string FileRole, RuleHint Hint);
public sealed record RuleHint(string? Category, string? Strength, IReadOnlyList<string> Risks, IReadOnlyList<string> Items);
public sealed record RuleExcluded(string ClauseKey, string Text, string FileId, string FileName, string FileRole,
    string Path, string Section, int Page, string? Location, string? Party, string? Evidence,
    IReadOnlyList<string>? Tags, string Reason, double Score, string? RuleCategory, string? RuleStrength);
public sealed record RuleItem
{
    public required string Id { get; init; }
    public required int No { get; init; }
    public required string ClauseKey { get; init; }
    public required string Title { get; init; }
    public required string Text { get; init; }
    public required string Category { get; init; }
    public string? Strength { get; set; }
    public required IReadOnlyList<Risk> Risks { get; set; }
    public required IReadOnlyList<RedLineCheck> Checks { get; set; }
    public required string FileId { get; init; }
    public required string FileName { get; init; }
    public required string FileRole { get; init; }
    public required string Path { get; init; }
    public required string Section { get; init; }
    public required int Page { get; init; }
    public required string Owner { get; init; }
    public required string Reviewer { get; init; }
    public required IReadOnlyList<string> Supporters { get; init; }
    public string? Location { get; init; }
    public string? Party { get; init; }
    public string? Evidence { get; init; }
    public IReadOnlyList<string>? Tags { get; init; }
    public string? RequirementType { get; init; }
    public string? ReviewItem { get; init; }
    public IReadOnlyList<string>? AlsoInvolved { get; init; }
    public required double Score { get; init; }
    public required string Source { get; init; }
    public string? Summary { get; init; }
    public string? Quote { get; init; }
    public string? Reason { get; init; }
    public double? Confidence { get; init; }
    public bool NeedsReview => ReviewReasons.Count > 0;
    public required IReadOnlyList<string> ReviewReasons { get; set; }
    public string? RuleCategory { get; init; }
    public string? RuleStrength { get; init; }
}

public static partial class RuleEngine
{
    private const int TextCap = 600;
    private static readonly string[] BuiltinModules = ["technical", "delivery", "price", "commercial", "quality", "aftersales"];
    private static readonly string[] DefaultAliases = ["BESS Supplier", "BESS Contractor", "BESS OEM", "Supplier", "Contractor（BESS）", "Respondent", "Tenderer"];
    private static readonly JsonSerializerOptions KeyJson = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };
    private static readonly Regex SentenceSplit = new(@"(?<=[。；;！？])|(?<=\.)\s+(?=[A-Z(])");
    private sealed record Checklist(JsonElement Rule, string Id, string Name, string Module, Regex Terms);
    private sealed record Hit(Checklist Item, bool Named, string[] Matches, int Specificity);
    private sealed record PatternRule(JsonElement Rule, Regex Pattern);
    private sealed record Tag(string? Category, string? Strength, double Score, Risk[] Risks);
    private sealed record Requirement(string Text, string? ReviewItem = null, string[]? Also = null, string? Category = null,
        JsonElement? Model = null);
    private sealed record Decision(string? Party = null, string? Evidence = null, string[]? Tags = null,
        string? Type = null, string? Excluded = null, string? Review = null, string? Reason = null);
    private sealed record Clause(string Text, int Page, RuleSection Section, string? Location = null, Decision? Decision = null);
    private sealed record Role(string Id, string Label, int Score, int Precedence, bool Extract);
    private sealed record Merge(bool Include, string? Category, string? Strength, IReadOnlyList<Risk> Risks,
        string Source, string[] Reviews, string? Excluded = null, string? Summary = null,
        string? Quote = null, string? Reason = null, double? Confidence = null);

    private static JsonElement? Prop(JsonElement? item, string name) =>
        item is { ValueKind: JsonValueKind.Object } value && value.TryGetProperty(name, out var result) ? result : null;
    private static string? String(JsonElement? value) => value is { ValueKind: JsonValueKind.String } x ? x.GetString() : null;
    private static string? Get(JsonElement? item, string name) => String(Prop(item, name));
    private static bool Flag(JsonElement? item, string name) => Prop(item, name)?.ValueKind == JsonValueKind.True;
    private static double? Number(JsonElement? item, string name) =>
        Prop(item, name) is { ValueKind: JsonValueKind.Number } x && x.TryGetDouble(out var n) ? n : null;
    private static IEnumerable<JsonElement> Array(JsonElement? value) =>
        value is { ValueKind: JsonValueKind.Array } x ? x.EnumerateArray().ToArray() : [];
    private static IEnumerable<JsonElement> List(JsonElement? item, string name) => Array(Prop(item, name));
    private static string[] Strings(JsonElement? item, string name) => List(item, name).Select(x => String(x)).OfType<string>().ToArray();
    private static IEnumerable<JsonElement> Enabled(JsonElement? item, string name) => List(item, name).Where(x => Flag(x, "enabled"));
    private static string Cut(string text, int limit) => text[..Math.Min(text.Length, limit)];
    private static string NormalizeCategory(string category) => category == "deviation" ? "commercial" : category;
    private static string Compact(string text) => Regex.Replace(text, @"\s+", "").ToLowerInvariant();
    private static string CompactName(string text) => Compact(text.Normalize(NormalizationForm.FormKC));
    public static string ClauseKey(string text) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(Compact(text))))[..16].ToLowerInvariant();
    private static int Rank(string? strength) => strength switch { "prohibited" => 4, "mandatory" => 3, "required" => 2, "recommended" => 1, _ => 0 };
    private static Regex? Safe(string? pattern)
    {
        if (string.IsNullOrWhiteSpace(pattern)) return null;
        try { return new Regex(pattern, RegexOptions.IgnoreCase | RegexOptions.CultureInvariant | RegexOptions.ECMAScript, TimeSpan.FromSeconds(1)); }
        catch (ArgumentException) { return null; }
    }
    private static Regex[] Expressions(IEnumerable<string> values, bool keyword = false) =>
        values.Select(x => Safe(keyword && Regex.IsMatch(x, "^[A-Za-z]") ? @"\b" + x : x)).OfType<Regex>().ToArray();
    private static string KeywordPattern(IEnumerable<string> words)
    {
        var parts = words.Select(x => x.Trim()).Where(x => x.Length > 0).Select(word =>
        {
            var text = Regex.Replace(word, @"\s*\*\s*", "*");
            text = string.Join(".{0,20}?", text.Split('*').Select(part =>
                string.Join(@"\s+", Regex.Split(part, @"\s+").Select(Regex.Escape))));
            return (Regex.IsMatch(word, "^[a-zA-Z0-9]") ? @"\b" : "") + text +
                (Regex.IsMatch(word, "[a-zA-Z0-9]$") ? @"\b" : "");
        }).ToArray();
        return parts.Length == 0 ? "" : "(?:" + string.Join('|', parts) + ")";
    }
    private static PatternRule[] Patterns(IEnumerable<JsonElement> rules)
    {
        return rules.Select(x => new { Rule = x, Regex = Safe(string.Join('|', new[] { Get(x, "pattern")?.Trim(), KeywordPattern(Strings(x, "keywords")) }.Where(y => !string.IsNullOrEmpty(y)))) })
            .Where(x => x.Regex != null).Select(x => new PatternRule(x.Rule, x.Regex!)).ToArray();
    }
    private static Risk AsRisk(JsonElement value) => new(Get(value, "label") ?? "", Get(value, "severity") ?? "low", Get(value, "advice") ?? "");
    private static bool IsMatch(Regex pattern, string text)
    {
        try { return pattern.IsMatch(text); }
        catch (RegexMatchTimeoutException) { return false; }
    }
    private static int Count(Regex pattern, string text, int cap)
    {
        try { return pattern.Matches(text).Take(cap).Count(); }
        catch (RegexMatchTimeoutException) { return 0; }
    }

    private static Hit[] Hits(Checklist[] items, string text)
    {
        var compact = CompactName(text);
        return items.Select(item =>
        {
            var named = item.Name.Length > 0 && compact.Contains(item.Name, StringComparison.Ordinal);
            var matches = item.Terms.Matches(text).Select(m => CompactName(m.Value)).ToList();
            if (named) matches.Add(item.Name);
            return new Hit(item, named, matches.ToArray(), matches.Select(m => m.Length).DefaultIfEmpty().Max());
        }).Where(x => x.Named || x.Specificity > 0).OrderByDescending(x => x.Named).ThenByDescending(x => x.Specificity).ToArray();
    }

    private static Requirement Fallback(string text, Hit[] hits)
    {
        if (hits.Length == 0) return new Requirement(text);
        var selected = hits[0];
        var also = hits.Skip(1).Where(hit => hit.Named || hit.Matches.Any(match =>
            selected.Matches.Contains(match) || !selected.Matches.Any(own => own.Contains(match, StringComparison.Ordinal))))
            .Select(hit => hit.Item.Id).ToArray();
        return new Requirement(text, selected.Item.Id, also);
    }

    private static Requirement[] Split(Checklist[] items, string text)
    {
        const string cue = @"须|[应需](?:当|确保|满足|具备|包括|达到|采用|符合|记录|校准|检查|核对|复核|验收)|提交|提供|完成|使用|不少于|不低于|不得|\b(must|shall|required|submit|provide|complete|perform|conduct)\b";
        var parts = SentenceSplit.Split(text).SelectMany(sentence => Regex.Split(sentence, @"[，,]\s*|并且|以及|同时|\s+and\s+", RegexOptions.IgnoreCase))
            .Select(part => part.Trim()).Where(part => part.Length > 0).ToArray();
        if (parts.Length < 2 || parts.Any(part => !Regex.IsMatch(part, cue, RegexOptions.IgnoreCase))) return [];
        var result = parts.Select(part => Fallback(part, Hits(items, part))).ToArray();
        return result.All(x => x.ReviewItem != null) && result.Select(x => x.ReviewItem).Distinct().Count() > 1 ? result : [];
    }

    private static Merge MergeVerdict(Tag tag, bool keep, string? category, JsonElement? verdict, string? modelSource, double minimum)
    {
        if (verdict is null) return new(keep, category, tag.Strength, tag.Risks, "rule",
            modelSource != null && keep ? ["模型未复核，这是规则结果"] : []);
        var summary = Get(verdict, "summary");
        var quote = Get(verdict, "quote");
        var reason = Get(verdict, "reason");
        var confidence = Number(verdict, "confidence");
        var high = tag.Risks.Where(x => x.Severity == "high").ToArray();
        var guarded = Rank(tag.Strength) == 4 || high.Length > 0;
        var source = modelSource ?? "sample";
        if (!Flag(verdict, "isRequirement"))
            return guarded ? new(true, category, tag.Strength, tag.Risks, source, ["模型认为这不是要求，但规则判为否决或高风险"],
                Summary: summary, Quote: quote, Reason: reason, Confidence: confidence)
                : new(false, null, null, [], source, [], reason ?? "模型判定不是要求");
        var reviews = new List<string>();
        if (Get(verdict, "party") != "bidder")
        {
            var who = Get(verdict, "party") == "owner" ? "业主" : "其他承包商";
            if (!guarded) return new(false, null, null, [], source, [], who + "的责任" + (string.IsNullOrEmpty(summary) ? "" : "：" + summary));
            reviews.Add("模型认为这是" + who + "的责任，但规则判为否决或高风险");
        }
        var strength = Get(verdict, "strength");
        if (Rank(tag.Strength) == 4 && Rank(strength) != 4)
        {
            strength = "prohibited";
            reviews.Add("规则判为否决，模型判得更低，先按否决保留");
        }
        else if (Rank(tag.Strength) >= 3 && Rank(strength) < 3) reviews.Add("规则判为强制，模型判得更低");
        else if (Rank(strength) == 4) reviews.Add("模型判为否决，规则没有");
        var risks = List(verdict, "risks").Select(AsRisk).ToList();
        if (high.Length > 0 && !risks.Any(x => x.Severity == "high"))
        {
            risks.AddRange(high);
            reviews.Add("规则判为高风险，模型没有标，先保留");
        }
        if (confidence < minimum) reviews.Add(FormattableString.Invariant($"模型置信度低（{confidence}）"));
        return new(true, Get(verdict, "category"), strength, risks, source, reviews.ToArray(),
            Summary: summary, Quote: quote, Reason: reason, Confidence: confidence);
    }

    public static AnalysisResult Analyze(ExtractionResult extraction, JsonElement rules, JsonElement? verdicts = null)
    {
        var options = Prop(rules, "options");
        var minimumPage = (int)(Number(options, "minCharsPerPage") ?? 40);
        var minimumClause = (int)(Number(options, "clauseMinLength") ?? 24);
        var maximumClause = (int)(Number(options, "clauseMaxLength") ?? 700);
        var minimumScore = Number(options, "minCategoryScore") ?? 2;
        var minimumConfidence = Number(Prop(rules, "judge"), "minConfidence") ?? .7;
        var guards = Prop(rules, "guards");
        var aliases = Prop(rules, "bidderAliases") is null ? DefaultAliases : Strings(rules, "bidderAliases");
        var standards = Prop(guards, "standards");
        var modules = List(rules, "modules").Where(x => Get(x, "id") != null).ToDictionary(x => Get(x, "id")!);
        string? AsModule(string? id) => id != null && modules.ContainsKey(id) ? id : null;
        var reviews = Enabled(rules, "items").Where(x => Get(x, "id") != null).ToDictionary(x => Get(x, "id")!);
        var checklist = reviews.Values.Select(item =>
        {
            var pattern = Safe(KeywordPattern(Strings(item, "terms").OrderByDescending(x => x.Length)));
            return pattern is null ? null : new Checklist(item, Get(item, "id")!, CompactName(Get(item, "name") ?? ""), Get(item, "moduleId") ?? "", pattern);
        }).OfType<Checklist>().ToArray();
        var roleRules = Enabled(rules, "fileRoles").Select(x => (Rule: x, Names: Expressions(Strings(x, "namePatterns")), Keywords: Expressions(Strings(x, "contentKeywords"), true))).ToArray();
        var categoryRules = Enabled(rules, "categories").Select(x => (
            Category: NormalizeCategory(Get(x, "category") ?? ""), Weight: Number(x, "weight") ?? 1,
            Keywords: Expressions(Strings(x, "keywords"), true))).ToArray();
        var categoryIds = BuiltinModules.Concat(modules.Keys).Concat(categoryRules.Select(x => x.Category)).Distinct().ToArray();
        var headings = Expressions(Enabled(rules, "headings").Select(x => Get(x, "pattern")).OfType<string>());
        var must = Enabled(guards, "mustWords").Select(x => (Word: Get(x, "word") ?? "", Level: Get(x, "level"), Category: Get(x, "category")))
            .Where(x => x.Word.Length > 0).Select(x => (x.Word, x.Level, x.Category, Pattern: Safe(KeywordPattern([x.Word]))!)).ToArray();
        var mandatory = Patterns(Enabled(rules, "mandatory")).Select(x => (Pattern: x.Pattern, Level: Get(x.Rule, "strength")))
            .Concat(must.Where(x => x.Level != "risk").Select(x => (x.Pattern, x.Level))).ToArray();
        var riskRules = Patterns(Enabled(rules, "risks")).Select(x => (x.Pattern, Risk: AsRisk(x.Rule), Category: Get(x.Rule, "category") ?? "commercial"))
            .Concat(must.Where(x => x.Level == "risk").Select(x => (x.Pattern, Risk: new Risk("必查词：" + x.Word, "high", "必查词命中，请人工核对"), Category: x.Category ?? "commercial"))).ToArray();
        var canonicalRisks = List(rules, "risks").Select(AsRisk).GroupBy(x => Regex.Replace(x.Label, @"\s+", "")).ToDictionary(x => x.Key, x => x.Last());
        var modelSource = verdicts is null ? null : Get(verdicts, "source") ?? "sample";
        var lookup = Prop(verdicts, "verdicts") ?? verdicts;
        var files = new List<RuleFile>();
        var items = new List<RuleItem>();
        var excluded = new List<RuleExcluded>();
        var candidates = new List<RuleCandidate>();
        var seen = new HashSet<string>();
        var completed = new List<(RuleItem Item, CheckResult Result, bool Verified)>();

        Tag TagText(string text, string section)
        {
            var scores = categoryIds.ToDictionary(x => x, _ => 0d);
            foreach (var rule in categoryRules)
                scores[rule.Category] += rule.Keywords.Sum(k => Count(k, text, 3) + Count(k, section, 1)) * rule.Weight;
            var best = scores.OrderByDescending(x => x.Value).First();
            var strength = mandatory.Where(x => IsMatch(x.Pattern, text)).OrderByDescending(x => Rank(x.Level)).Select(x => x.Level).FirstOrDefault();
            var risks = riskRules.Where(x => IsMatch(x.Pattern, text)).ToArray();
            return new(best.Value > 0 ? best.Key : risks.Length > 0 ? NormalizeCategory(risks[0].Category) : null,
                strength, Math.Floor(best.Value * 10 + .5) / 10, risks.Select(x => x.Risk).ToArray());
        }

        foreach (var file in extraction.Files)
        {
            var role = new Role("other", "其他", 0, 25, true);
            var head = Cut(string.Join('\n', file.Pages.Take(2).Select(x => x.Text)), 8000);
            var folder = file.Path.Contains('/') ? file.Path[..file.Path.LastIndexOf('/')] : "";
            foreach (var (rule, names, keywords) in roleRules)
            {
                var score = names.Sum(p => IsMatch(p, file.Name) ? 3 : folder.Length > 0 && IsMatch(p, folder) ? 2 : 0) + keywords.Count(p => IsMatch(p, head));
                var precedence = (int)(Number(rule, "precedence") ?? 25);
                if (score > role.Score || (score == role.Score && score > 0 && precedence > role.Precedence))
                    role = new Role(Get(rule, "role") ?? "other", Get(rule, "label") ?? "其他", score, precedence, Flag(rule, "extractClauses"));
            }
            var pages = file.Pages.Where(x => Compact(x.Text).Length >= minimumPage).ToArray();
            var (sections, clauses) = role.Extract
                ? Segment(pages.Where(p => p.Sheet is null).ToArray(), headings, minimumClause, maximumClause)
                : (new List<RuleSection>(), new List<Clause>());
            foreach (var page in file.Pages)
            {
                if (page.Sheet != null && page.Rows != null) SegmentWorksheet(page, role.Extract, aliases, sections, clauses);
                SegmentDocxTables(page, aliases, sections, clauses);
            }
            var fileId = $"F{files.Count + 1:00}";
            files.Add(new(fileId, file.Name, file.Path, file.Status, file.TotalPages, pages.Length,
                pages.Sum(x => x.Text.Length), role.Id, role.Label, role.Score, role.Precedence, role.Extract, clauses.Count, sections));

            foreach (var clause in clauses)
            {
                var text = clause.Text;
                var decision = clause.Decision;
                var section = clause.Section.Title;
                var tag = TagText(text, section);
                var hard = Rank(tag.Strength) >= 3;
                if (tag.Category is null && hard)
                    tag = tag with { Category = role.Id switch { "technical_spec" or "drawing" or "reference" => "technical", "boq" => "price", _ => "commercial" } };
                var keep = tag.Risks.Length > 0 || hard ||
                    ((Rank(tag.Strength) == 2 || role.Id == "clarification") && tag.Score >= minimumScore);
                var hits = Hits(checklist, text);
                var key = ClauseKey(clause.Location is null ? text : JsonSerializer.Serialize(new[] { file.Path, clause.Location, text }, KeyJson));
                var verdict = Prop(lookup, key);
                var snippet = Cut(text, TextCap);
                var quote = Get(verdict, "quote");
                if (verdict is not null && decision is null &&
                    (string.IsNullOrWhiteSpace(quote) || !Compact(snippet).Contains(Compact(quote), StringComparison.Ordinal))) verdict = null;
                if (decision?.Excluded is null && (decision != null || tag.Strength != null || tag.Risks.Length > 0 || tag.Score > 0 || hits.Length > 0))
                    candidates.Add(new(key, decision != null, snippet, section, file.Name, role.Id,
                        new(AsModule(tag.Category) ?? hits.FirstOrDefault()?.Item.Module, tag.Strength, tag.Risks.Select(x => x.Label).ToArray(), hits.Select(x => x.Item.Id).ToArray())));
                var ruleCategory = hits.FirstOrDefault()?.Item.Module ?? AsModule(tag.Category);
                var merged = decision is not null
                    ? new Merge(decision.Excluded is null, Get(verdict, "category") ?? ruleCategory,
                        IsFixed(decision) ? "required" : tag.Strength ?? "required", tag.Risks,
                        verdict is null ? "rule" : modelSource!, decision.Review is null ? [] : [decision.Review],
                        decision.Excluded, Get(verdict, "summary"), Reason: decision.Reason ?? decision.Review)
                    : MergeVerdict(tag, keep || (verdict is null && hits.Length > 0), ruleCategory, verdict, modelSource, minimumConfidence);
                if (!merged.Include)
                {
                    var reason = merged.Excluded ?? (tag.Strength != null || tag.Risks.Length > 0 || tag.Score > 0 ? "规则没有选中" : null);
                    if (reason != null) excluded.Add(new(key, snippet, fileId, file.Name, role.Id, file.Path, section, clause.Page,
                        clause.Location, decision?.Party, decision?.Evidence, decision?.Tags, reason, tag.Score, tag.Category, tag.Strength));
                    continue;
                }
                var modelRequirement = verdict != null && (decision != null ||
                    (Flag(verdict, "isRequirement") && Get(verdict, "party") == "bidder"));
                var modelRequirements = modelRequirement ? List(verdict, "requirements")
                    .Select(x => new Requirement(Get(x, "text") ?? "", Get(x, "reviewItem"), Strings(x, "alsoInvolved"), Get(x, "category"), x))
                    .Where(x => x.Text.Trim().Length > 0 && snippet.Contains(x.Text, StringComparison.Ordinal)).ToArray() : [];
                if (decision is null && modelRequirements.Length > 0)
                {
                    var childTags = modelRequirements.Select(x => TagText(x.Text, section)).ToArray();
                    var omittedVeto = tag.Strength == "prohibited" && !childTags.Any(x => x.Strength == "prohibited");
                    var omittedRisk = tag.Risks.Any(risk => risk.Severity == "high" &&
                        !childTags.Any(child => child.Risks.Any(candidate => candidate.Label == risk.Label)));
                    if (omittedVeto || omittedRisk) modelRequirements = [];
                }
                var ruleRequirements = verdict is null && hits.Length > 1 ? Split(checklist, text) : [];
                var matched = modelRequirements.Length > 0 ? modelRequirements : ruleRequirements;
                var preferred = Get(verdict, "reviewItem");
                if (preferred != null && !reviews.ContainsKey(preferred)) preferred = null;
                var requirements = matched.Length > 0 ? matched : modelRequirement && (decision is null || preferred != null)
                    ? [new Requirement(text, preferred, Strings(verdict, "alsoInvolved"))] : [Fallback(text, hits)];
                var groups = requirements.GroupBy(x => Regex.Replace(x.Text.Trim(), @"[。；;！？.!?]+$", "").Trim()).ToArray();
                foreach (var group in groups)
                {
                    var fragment = group.First().Text;
                    var validIds = group.SelectMany(x => (x.Also ?? []).Prepend(x.ReviewItem)).OfType<string>().Where(reviews.ContainsKey).Distinct().ToArray();
                    var selectedIds = group.Select(x => x.ReviewItem).OfType<string>().Where(validIds.Contains).Distinct().ToArray();
                    var selected = selectedIds.Length > 1
                        ? Hits(checklist, fragment).FirstOrDefault(x => selectedIds.Contains(x.Item.Id))?.Item.Id
                            ?? (selectedIds.Contains(preferred) ? preferred : selectedIds[0])
                        : selectedIds.FirstOrDefault();
                    JsonElement? review = selected is null ? null : reviews[selected];
                    var chosen = group.FirstOrDefault(x => x.ReviewItem == selected) ?? group.First();
                    var category = chosen.Category ?? group.First().Category;
                    var itemKey = groups.Length > 1 ? key + ":req:" + ClauseKey((selected ?? AsModule(category) ?? "") + ":" + fragment) : key;
                    var assigned = AsModule(Get(review, "moduleId")) ?? AsModule(category ?? merged.Category) ?? "unassigned";
                    var dedupe = clause.Location != null ? itemKey : matched.Length > 0
                        ? JsonSerializer.Serialize(new[] { Regex.Replace(fragment.Trim(), @"\s+", " ").ToLowerInvariant(), selected ?? assigned }, KeyJson)
                        : Regex.Replace(Cut(fragment, 140).ToLowerInvariant(), @"[^a-z0-9一-龥]", "");
                    if (!seen.Add(dedupe)) continue;
                    var sourceFragment = fragment != text;
                    var modelChild = decision is null && sourceFragment ? chosen.Model : null;
                    var fragmentTag = decision is null && (ruleRequirements.Length > 0 || modelChild != null) ? TagText(fragment, section) : null;
                    var strength = fragmentTag is null ? merged.Strength : fragmentTag.Strength;
                    var fragmentRisks = fragmentTag?.Risks ?? merged.Risks;
                    var reasons = merged.Reviews.AsEnumerable();
                    if (modelChild != null && fragmentTag != null)
                    {
                        reasons = merged.Confidence < minimumConfidence
                            ? [FormattableString.Invariant($"模型置信度低（{merged.Confidence}）")] : [];
                        var childStrength = Get(modelChild, "strength");
                        if (Rank(childStrength) > 0)
                        {
                            if (fragmentTag.Strength == "prohibited" && childStrength != "prohibited")
                                reasons = reasons.Append("规则判为否决，模型判得更低，先按否决保留");
                            else
                            {
                                strength = childStrength;
                                if (Rank(fragmentTag.Strength) >= 3 && Rank(childStrength) < 3)
                                    reasons = reasons.Append("规则判为强制，模型判得更低");
                                else if (childStrength == "prohibited" && fragmentTag.Strength != "prohibited")
                                    reasons = reasons.Append("模型判为否决，规则没有");
                            }
                        }
                        if (Prop(modelChild, "risks") is { ValueKind: JsonValueKind.Array } childRisks)
                        {
                            fragmentRisks = Array(childRisks).Select(AsRisk).ToArray();
                            var protectedRisks = fragmentTag.Risks.Where(risk => risk.Severity == "high" &&
                                !fragmentRisks.Any(candidate => candidate.Label == risk.Label && candidate.Severity == "high")).ToArray();
                            if (protectedRisks.Length > 0)
                            {
                                reasons = reasons.Append("规则判为高风险，模型没有标，先保留");
                                fragmentRisks = MergeRisks(fragmentRisks, protectedRisks);
                            }
                        }
                    }
                    var modelEvidence = decision != null || !modelRequirement ? null : sourceFragment ? modelChild : verdict;
                    var program = RedLines.Evaluate(fragment, review, Prop(modelEvidence, "values"), standards,
                        Prop(modelEvidence, "redLines"), text);
                    if (!IsFixed(decision) && program.Strength != null && strength != "prohibited") strength = program.Strength;
                    var riskList = MergeRisks(fragmentRisks, program.Risks).Select(r =>
                        canonicalRisks.TryGetValue(Regex.Replace(r.Label, @"\s+", ""), out var canonical)
                            ? new Risk(canonical.Label, r.Severity, canonical.Advice.Length > 0 ? canonical.Advice : r.Advice) : r)
                        .GroupBy(x => x.Label).Select(x => x.Last()).ToArray();
                    var defaults = modules.TryGetValue(assigned, out var module) ? Prop(module, "defaults") : null;
                    var supporters = Strings(review, "supporters");
                    var item = new RuleItem
                    {
                        Id = $"R{items.Count + 1:0000}", No = items.Count + 1, ClauseKey = itemKey,
                        Title = Title(fragment), Text = Cut(fragment, TextCap), Category = assigned, Strength = strength,
                        Risks = riskList, Checks = program.Checks, FileId = fileId, FileName = file.Name, FileRole = role.Id,
                        Path = file.Path, Section = section, Page = clause.Page, Location = clause.Location, Party = decision?.Party,
                        Evidence = decision?.Evidence, Tags = decision?.Tags, RequirementType = decision?.Type, ReviewItem = selected,
                        AlsoInvolved = selected != null ? validIds.Where(id => id != selected).ToArray() : null,
                        Owner = Get(review, "owner") ?? Get(defaults, "owner") ?? "SLS", Reviewer = Get(defaults, "reviewer") ?? "BSPD",
                        Supporters = supporters.Length > 0 ? supporters : Strings(defaults, "supporters"), Score = tag.Score, Source = merged.Source,
                        Summary = sourceFragment ? null : merged.Summary, Quote = sourceFragment ? fragment : merged.Quote,
                        Reason = merged.Reason, Confidence = merged.Confidence, ReviewReasons = reasons.Concat(program.Reasons).Distinct().ToArray(),
                        RuleCategory = tag.Category, RuleStrength = fragmentTag is null ? tag.Strength : fragmentTag.Strength
                    };
                    items.Add(item);
                    if (selected != null) completed.Add((item, program, modelEvidence != null));
                }
            }
        }
        if (modelSource != null)
        {
            foreach (var group in completed.GroupBy(x => x.Item.ReviewItem!))
            {
                if (group.Any(x => !x.Verified)) continue;
                var result = RedLines.EvaluateMissing(reviews[group.Key], group.Select(x => x.Result).ToArray());
                var target = group.OrderByDescending(x => Rank(x.Item.Strength)).First().Item;
                if (result.Strength != null && target.RequirementType is null && target.Tags?.Contains("配合") != true)
                    target.Strength = result.Strength;
                target.Risks = MergeRisks(target.Risks, result.Risks);
                target.Checks = target.Checks.Concat(result.Checks).ToArray();
                target.ReviewReasons = target.ReviewReasons.Concat(result.Reasons).ToArray();
            }
        }
        return new(files, items, excluded, candidates);
    }

    private static bool IsFixed(Decision? decision) => decision?.Type != null || decision?.Tags?.Contains("配合") == true;
    private static Risk[] MergeRisks(IReadOnlyList<Risk> current, IReadOnlyList<Risk> program) =>
        current.Where(r => !program.Any(x => x.Label == r.Label)).Concat(program).ToArray();

    private static string Title(string text)
    {
        var title = "";
        foreach (var part in Regex.Split(text, @"(?<=[。；;:：])|(?<=\.)\s"))
        {
            title += (title.Length > 0 ? " " : "") + part;
            if (title.Length >= 14) break;
        }
        return title.Length > 64 ? title[..62] + "…" : title;
    }
}
