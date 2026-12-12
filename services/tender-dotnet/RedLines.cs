using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace TenderDotnet;

public sealed record Risk(string Label, string Severity, string Advice);
public sealed record RedLineCheck(string Label, bool Hit, string? Level, string? Detail);
public sealed record CheckResult(
    string? Strength,
    IReadOnlyList<Risk> Risks,
    IReadOnlyList<RedLineCheck> Checks,
    IReadOnlyList<string> Reasons,
    bool IncompleteNumeric)
{
    internal bool ModelEvaluated { get; init; }
    internal IReadOnlySet<string> PresentFields { get; init; } = new HashSet<string>();
    internal IReadOnlySet<string> IncompleteFields { get; init; } = new HashSet<string>();
}

public static class RedLines
{
    private static readonly Dictionary<string, double> Days = new(StringComparer.OrdinalIgnoreCase)
    {
        ["天"] = 1, ["日"] = 1, ["day"] = 1, ["days"] = 1, ["d"] = 1,
        ["周"] = 7, ["星期"] = 7, ["week"] = 7, ["weeks"] = 7,
        ["月"] = 30.4, ["个月"] = 30.4, ["month"] = 30.4, ["months"] = 30.4,
        ["年"] = 365, ["year"] = 365, ["years"] = 365, ["yr"] = 365, ["yrs"] = 365
    };
    private static readonly Regex FieldSuffix = new(@"\s*\(([^()]*)\)\s*$");
    private static readonly Regex Spaces = new(@"\s+");
    private static readonly Regex StandardSeparators = new(@"[\s/_.-]+");
    private static readonly Regex NumericToken = new(
        @"(?<![A-Za-z\p{Nd}.,+-])[+-]?(?:[0-9]{1,3}(?:,[0-9]{3})+(?:\.[0-9]+)?|[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?(?![\p{Nd}]|[.,][0-9])",
        RegexOptions.CultureInvariant);
    private static readonly string[] PercentUnits = ["%", "percent", "per cent", "percentage"];
    private static readonly string[] KnownUnits = Days.Keys.Concat(PercentUnits)
        .OrderByDescending(unit => unit.Length).ToArray();

    public static CheckResult Evaluate(string text, JsonElement? item, JsonElement? values,
        JsonElement? standards, JsonElement? matchedRedLines = null, string? sourceText = null)
    {
        var output = new ResultBuilder();
        var lines = Elements(Get(item, "redLines")).ToArray();
        var numericLines = lines.Where(IsNumeric).ToArray();
        var fields = numericLines.Select(line => FieldKey(String(Get(line, "compiled"), "field")))
            .Where(field => field.Length > 0).ToHashSet(StringComparer.Ordinal);
        var matches = Elements(matchedRedLines).Where(value => value.ValueKind == JsonValueKind.String)
            .Select(value => value.GetString()!).ToHashSet(StringComparer.Ordinal);
        foreach (var line in lines.Where(line => !IsNumeric(line)))
        {
            var id = String(line, "id");
            var label = String(line, "text");
            if (id.Length > 0 && label.Length > 0 && matches.Contains(id))
                output.Raise(String(line, "level"), label, label);
        }

        output.ModelEvaluated = values?.ValueKind == JsonValueKind.Array;
        var evidence = Elements(values).ToLookup(value => FieldKey(String(value, "field")), StringComparer.Ordinal);
        if (fields.Count > 0 && values is { ValueKind: not (JsonValueKind.Array or JsonValueKind.Null) })
            output.Uncertain("数值提取结果格式无效");
        if (fields.Count > 0 && evidence.Any(group => !fields.Contains(group.Key)))
            output.Uncertain("数值提取结果含未配置的字段");

        var itemName = String(item, "name");
        foreach (var group in numericLines.GroupBy(line => FieldKey(String(Get(line, "compiled"), "field"))))
        {
            var field = String(Get(group.First(), "compiled"), "field");
            var label = $"{itemName}：{field}";
            if (group.Key.Length == 0)
            {
                output.Uncertain("数值红线未配置有效字段名");
                continue;
            }

            var candidates = evidence[group.Key].ToArray();
            if (candidates.Length == 0) continue;
            if (candidates.Length > 1)
            {
                output.Invalid(group.Key, label, "提取结果中该字段有多条记录，未比较");
                continue;
            }

            var candidate = candidates[0];
            var rawValue = Get(candidate, "value");
            if (rawValue?.ValueKind == JsonValueKind.Null) continue;
            if (!Number(rawValue, out var raw))
            {
                output.Invalid(group.Key, label, "提取结果没有有效数值，未比较");
                continue;
            }
            var rawUnitNode = Get(candidate, "unit");
            if (rawUnitNode is { ValueKind: not (JsonValueKind.String or JsonValueKind.Null) })
            {
                output.Invalid(group.Key, label, "提取结果中的单位格式无效，未比较");
                continue;
            }
            var rawUnit = String(candidate, "unit");
            if (!Grounded(candidate, raw, rawUnit, text, sourceText))
            {
                output.Invalid(group.Key, label, $"原文依据无法核验 {Format(raw)}{rawUnit}，未比较");
                continue;
            }

            foreach (var line in group)
            {
                var compiled = Get(line, "compiled");
                var configuredField = String(compiled, "field");
                var unit = String(compiled, "unit");
                if (unit.Length == 0) unit = UnitOf(configuredField);
                var converted = Convert(raw, rawUnit, unit);
                if (converted is not { } value)
                {
                    output.Invalid(group.Key, label, $"抽到 {Format(raw)}{rawUnit}，单位和「{configuredField}」对不上，未比较");
                    continue;
                }
                output.PresentFields.Add(group.Key);

                var op = String(compiled, "op");
                if (op == "missing") continue;
                if (!Number(Get(compiled, "value"), out var threshold) || op is not (">" or ">=" or "<" or "<="))
                {
                    output.Invalid(group.Key, label, "数值红线缺少有效比较条件");
                    continue;
                }
                var hit = op switch
                {
                    ">" => value > threshold,
                    ">=" => value >= threshold,
                    "<" => value < threshold,
                    _ => value <= threshold
                };
                var level = String(line, "level");
                var measurement = $"{configuredField} {Format(value)}{unit}";
                var limit = $"{op} {Format(threshold)}{unit}";
                if (hit)
                    output.Raise(level, $"{itemName}：{measurement}", $"{measurement} {limit} → {LevelLabel(level)}");
                else
                    output.Checks.Add(new($"{itemName}：{measurement}", false, null, $"{measurement}，未触碰红线（{limit}）"));
            }
        }

        foreach (var standard in Elements(standards))
        {
            var code = String(standard, "code");
            if (!ContainsStandard(text, code)) continue;
            var expires = String(standard, "expires");
            var note = String(standard, "note");
            switch (String(standard, "status"))
            {
                case "have":
                    output.Checks.Add(new($"资质：{code}", false, null, expires.Length == 0 ? "我方已有" : $"我方已有，有效期至 {expires}"));
                    break;
                case "missing":
                    output.Raise("high", $"资质缺口：{code}", $"标书要求 {code}，我方没有");
                    break;
                case "version":
                    var why = note.Length == 0 ? "版本不符" : $"版本不符（{note}）";
                    output.Raise("high", $"资质缺口：{code}", $"标书要求 {code}，{why}");
                    break;
            }
        }
        return output.Build();
    }

    public static CheckResult EvaluateMissing(JsonElement item, IReadOnlyList<CheckResult> results)
    {
        var output = new ResultBuilder();
        if (results.Count == 0 || results.Any(result => !result.ModelEvaluated)) return output.Build();

        var name = String(item, "name");
        foreach (var line in Elements(Get(item, "redLines")).Where(IsNumeric))
        {
            var compiled = Get(line, "compiled");
            if (String(compiled, "op") != "missing") continue;
            var field = String(compiled, "field");
            var key = FieldKey(field);
            if (key.Length == 0 || results.Any(result => result.PresentFields.Contains(key)
                || result.IncompleteFields.Contains(key) || result.IncompleteFields.Contains("")))
                continue;

            var level = String(line, "level");
            var detail = $"整个「{name}」都没有写明{field} → {LevelLabel(level)}";
            output.Raise(level, $"{name}：缺少{field}", detail, $"{name}：未写明{field}");
        }
        return output.Build();
    }

    private static bool Grounded(JsonElement evidence, double raw, string unit, string text, string? sourceText)
    {
        var quoteNode = Get(evidence, "evidence") ?? Get(evidence, "quote");
        if (quoteNode is { ValueKind: not (JsonValueKind.String or JsonValueKind.Null) }) return false;
        var quote = quoteNode?.ValueKind == JsonValueKind.String ? quoteNode.Value.GetString() : null;
        var source = sourceText ?? text;
        if (quote is not null && (string.IsNullOrWhiteSpace(quote)
            || !text.Contains(quote, StringComparison.Ordinal) || !source.Contains(quote, StringComparison.Ordinal)))
            return false;

        return ContainsMeasurement(text, raw, unit, quote)
            && (source == text || ContainsMeasurement(source, raw, unit, quote));
    }

    private static bool ContainsMeasurement(string input, double value, string unit, string? quote)
    {
        var text = input.Normalize(NormalizationForm.FormKC);
        quote = quote?.Normalize(NormalizationForm.FormKC);
        var expected = UnitKey(unit);
        foreach (Match token in NumericToken.Matches(text))
        {
            if (!double.TryParse(token.Value, NumberStyles.Float | NumberStyles.AllowThousands, CultureInfo.InvariantCulture, out var found)
                || found != value) continue;

            var tail = text[(token.Index + token.Length)..];
            var suffix = tail.TrimStart();
            var actual = KnownUnits.FirstOrDefault(known => HasUnit(suffix, known));
            var unitMatches = actual is not null
                ? UnitsEquivalent(expected, actual)
                : expected.Length == 0 || HasUnit(suffix, expected);
            if (!unitMatches) continue;
            if (quote is null) return true;

            // Contain the entire source token in the quote so a cropped quote cannot change its unit or magnitude.
            var end = token.Index + token.Length;
            if (expected.Length > 0) end += tail.Length - suffix.Length + (actual ?? expected).Length;
            var quoteStart = text.IndexOf(quote, Math.Max(0, end - quote.Length), StringComparison.Ordinal);
            if (quoteStart >= 0 && quoteStart <= token.Index) return true;
        }
        return false;
    }

    private static bool HasUnit(string suffix, string unit)
    {
        if (!suffix.StartsWith(unit, StringComparison.OrdinalIgnoreCase)) return false;
        return !char.IsAsciiLetter(unit[^1]) || suffix.Length == unit.Length || !char.IsAsciiLetterOrDigit(suffix[unit.Length]);
    }

    private static bool UnitsEquivalent(string left, string right) =>
        left == right || (PercentUnits.Contains(left) && PercentUnits.Contains(right))
        || (Days.TryGetValue(left, out var a) && Days.TryGetValue(right, out var b) && a == b);

    private static double? Convert(double value, string from, string to)
    {
        var source = UnitKey(from);
        var target = UnitKey(to);
        if (target.Length == 0 || UnitsEquivalent(source, target)) return value;
        if (Days.TryGetValue(source, out var a) && Days.TryGetValue(target, out var b))
        {
            var scaled = value * a / b * 100;
            return double.IsFinite(scaled) ? Math.Floor(scaled + 0.5) / 100 : null;
        }
        return null;
    }

    private static bool ContainsStandard(string text, string code)
    {
        var identifier = StandardSeparators.Replace(code.Trim(), "");
        if (identifier.Length == 0) return false;
        var pattern = string.Join(@"[\s/_.-]*", identifier.Select(character => Regex.Escape(character.ToString())));
        return Regex.IsMatch(text, $@"(?<![A-Za-z0-9]){pattern}(?![A-Za-z0-9])",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    }

    private static bool IsNumeric(JsonElement line) => String(Get(line, "compiled"), "mode") == "check";
    private static string FieldKey(string field)
    {
        var normalized = field.Normalize(NormalizationForm.FormKC);
        if (KnownUnits.Contains(UnitKey(UnitOf(normalized)))) normalized = FieldSuffix.Replace(normalized, "");
        return Spaces.Replace(normalized, "").ToLowerInvariant();
    }
    private static string UnitOf(string field) => Regex.Replace(FieldSuffix.Match(field.Normalize(NormalizationForm.FormKC)).Groups[1].Value, @"^占合同价\s*", "").Trim();
    private static string UnitKey(string unit) => Spaces.Replace(unit.Normalize(NormalizationForm.FormKC).Trim(), " ").ToLowerInvariant();
    private static string Format(double number) => number.ToString("G", CultureInfo.InvariantCulture);
    private static JsonElement? Get(JsonElement? value, string property) =>
        value is { ValueKind: JsonValueKind.Object } element && element.TryGetProperty(property, out var child) ? child : null;
    private static string String(JsonElement? value, string property) =>
        Get(value, property) is { ValueKind: JsonValueKind.String } child ? child.GetString()!.Trim() : "";
    private static IEnumerable<JsonElement> Elements(JsonElement? value) =>
        value is { ValueKind: JsonValueKind.Array } element ? element.EnumerateArray() : [];
    private static bool Number(JsonElement? value, out double number)
    {
        number = 0;
        return value is { ValueKind: JsonValueKind.Number } element && element.TryGetDouble(out number) && double.IsFinite(number);
    }
    private static string LevelLabel(string level) => level switch
    {
        "veto" => "否决",
        "high" => "高风险",
        "medium" => "中风险",
        "low" => "低风险",
        _ => level
    };

    private sealed class ResultBuilder
    {
        public bool ModelEvaluated { get; set; }
        public HashSet<string> PresentFields { get; } = new(StringComparer.Ordinal);
        public HashSet<string> IncompleteFields { get; } = new(StringComparer.Ordinal);
        public List<RedLineCheck> Checks { get; } = [];
        private readonly List<Risk> risks = [];
        private readonly List<string> reasons = [];
        private string? strength;

        public void Uncertain(string detail)
        {
            IncompleteFields.Add("");
            reasons.Add($"数值校验待确认：{detail}");
        }

        public void Invalid(string field, string label, string detail)
        {
            Checks.Add(new(label, false, null, detail));
            IncompleteFields.Add(field);
            reasons.Add($"数值校验待确认：{label}，{detail}");
        }

        public void Raise(string level, string label, string detail, string? riskLabel = null)
        {
            if (level is not ("veto" or "high" or "medium" or "low")) return;
            Checks.Add(new(label, true, level, detail));
            if (level == "veto") strength = "prohibited";
            else risks.Add(new(riskLabel ?? label, level, $"程序校验：{detail}，请人工核对"));
            reasons.Add($"程序校验：{detail}");
        }

        public CheckResult Build() => new(strength, risks, Checks, reasons, IncompleteFields.Count > 0)
        {
            ModelEvaluated = ModelEvaluated,
            PresentFields = PresentFields,
            IncompleteFields = IncompleteFields
        };
    }
}
