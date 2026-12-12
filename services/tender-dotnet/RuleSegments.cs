using System.Text;
using System.Text.RegularExpressions;

namespace TenderDotnet;

public static partial class RuleEngine
{
    private static string? SectionNumber(string title)
    {
        var match = Regex.Match(title, @"^\s*(?:section|clause|article|chapter|annexure|appendix|part)?\s*([0-9]{1,2}(?:\.[0-9]{1,3}){0,4})\b",
            RegexOptions.IgnoreCase | RegexOptions.ECMAScript);
        if (!match.Success) match = Regex.Match(title, @"^\s*第\s*([一二三四五六七八九十百零〇\d]+)\s*[章节条卷]");
        return match.Success ? match.Groups[1].Value : null;
    }

    private static (List<RuleSection> Sections, List<Clause> Clauses) Segment(ExtractedPage[] pages, Regex[] headings, int min, int max)
    {
        var sections = new List<RuleSection>();
        var clauses = new List<Clause>();
        var section = new RuleSection("（文首）", null, pages.FirstOrDefault()?.Page ?? 1);
        var buffer = "";
        var pageNumber = section.Page;
        string? lead = null;
        var leadLeft = 0;
        var leadPage = 0;
        var enumeration = false;

        void Add(string text)
        {
            text = Regex.Replace(text, @"\s+", " ").Trim();
            if (text.Length == 0) return;
            var last = clauses.LastOrDefault();
            if (text.Length < min)
            {
                if (last != null && ReferenceEquals(last.Section, section) && last.Text.Length + text.Length < max)
                    clauses[^1] = last with { Text = last.Text + " " + text };
                return;
            }
            clauses.Add(new(text, pageNumber, section));
        }

        void Flush()
        {
            if (buffer.Trim().Length == 0) { buffer = ""; return; }
            var prefix = enumeration && lead != null && leadLeft > 0 && pageNumber - leadPage <= 1 ? lead + " " : "";
            if (prefix.Length > 0) leadLeft--;
            if (buffer.Length <= max) Add(prefix + buffer);
            else
            {
                var current = "";
                foreach (var sentence in SentenceSplit.Split(buffer))
                {
                    if (current.Length + sentence.Length > max && current.Length > 0) { Add(prefix + current); current = ""; }
                    current += sentence;
                }
                Add(prefix + Cut(current, max * 2));
            }
            if (!enumeration)
            {
                var tail = SentenceSplit.Split(buffer.Trim()).Last().Trim();
                var cue = Regex.IsMatch(tail, @"\b(must|shall|will|is required|are required|agrees? to|undertakes? to|responsible for|obligations?)\b|须|应|必须|不得|负责|承担", RegexOptions.IgnoreCase);
                var definition = Regex.IsMatch(tail, @"\b(means|includes?|defined as)\b|是指|系指|定义", RegexOptions.IgnoreCase);
                lead = Regex.IsMatch(tail, "[:：]$") && cue && !definition ? tail[Math.Max(0, tail.Length - 160)..] : null;
                leadLeft = lead is null ? 0 : 12;
                leadPage = pageNumber;
            }
            buffer = "";
            enumeration = false;
        }

        foreach (var page in pages)
        {
            foreach (var raw in page.Text.Split('\n'))
            {
                var marked = raw.StartsWith('\u0001');
                var line = Regex.Replace(marked ? raw[1..] : raw, @"\s+", " ").Trim();
                if (line.Length == 0) { Flush(); continue; }
                if (Regex.IsMatch(line, @"^(page\s*)?\d{1,4}(\s*(of|/)\s*\d{1,4})?$|^第\s*\d+\s*页", RegexOptions.IgnoreCase) ||
                    Regex.IsMatch(line, @"(\.{5,}|…{3,}|·{5,})\s*\d{1,4}\s*$")) continue;
                if (line.Length <= 120 && (marked || headings.Any(pattern => IsMatch(pattern, line))))
                {
                    Flush();
                    lead = null;
                    section = new(Cut(line, 90), SectionNumber(line), page.Page);
                    sections.Add(section);
                    pageNumber = page.Page;
                    if (line.Length <= 50 && !Regex.IsMatch(line, "[。；;]$")) continue;
                }
                if (Regex.IsMatch(line, @"^\s*(\(?[a-zA-Z]\)|\(?[ivxIVX]{1,4}\)|\(\d{1,2}\)|（\d{1,2}）|\d{1,2}[)、]|[•●▪◆■]\s|-\s|o\s+(?=[A-Z]))"))
                {
                    Flush();
                    pageNumber = page.Page;
                    enumeration = true;
                }
                if (buffer.Length == 0) pageNumber = page.Page;
                var concatenate = buffer.Length == 0 || (Regex.IsMatch(buffer, "[一-龥，。；：、）]$") && Regex.IsMatch(line, "^[一-龥（]"));
                buffer += (concatenate ? "" : " ") + line;
                if ((Regex.IsMatch(line, "[。；;]$") && buffer.Length >= min) || buffer.Length > max * 4) Flush();
            }
        }
        Flush();
        return (sections, clauses);
    }

    private static readonly Regex PartyColumn = new(@"\b(?:principal|owner|company|e\s?bop|c\s?bop|bop|tnsp|nsp|aemo|contractor|supplier|(?:bess|pcs)\s+(?:supply\s+)?oem|respondent|tenderer)\b", RegexOptions.IgnoreCase);
    private static readonly Regex Responsibility = new(@"\bresponsibilit(?:y|ies)$", RegexOptions.IgnoreCase);
    private static readonly Regex Mark = new(@"^(?:responsible|r|lead|provide req(?:uirements?)?\.?|comply with req\.?|support|review|approve|[aci]|nil|n/?a|[-–—])$", RegexOptions.IgnoreCase);
    private static string Cell(IReadOnlyList<string> cells, int index) => index >= 0 && index < cells.Count ? cells[index] : "";
    private static IEnumerable<int> Columns(IReadOnlyList<string> cells, Regex pattern) =>
        Enumerable.Range(0, cells.Count).Where(i => pattern.IsMatch(Cell(cells, i)));
    private static IEnumerable<int> Columns(IReadOnlyList<string> cells, string pattern) =>
        Columns(cells, new Regex(pattern, RegexOptions.IgnoreCase));
    private static string PartyName(string name)
    {
        var normalized = Regex.Replace(name.Normalize(NormalizationForm.FormKC).ToLowerInvariant(), @"\s+responsibilit(?:y|ies)\s*$", "");
        normalized = Regex.Replace(normalized, "[^a-z0-9]", "");
        return normalized == "besssupplycontractor" ? "besscontractor" : normalized;
    }

    private static Decision DecideParties((string Name, string Mark)[] columns, IReadOnlySet<string> aliases)
    {
        var parties = columns.Select(x => (x.Name, Own: aliases.Contains(PartyName(x.Name)),
            Mark: Regex.Replace(Regex.Replace(x.Mark.Trim().ToLowerInvariant(), "[.。]", ""), @"\s+", " "))).ToArray();
        var own = parties.Where(x => x.Own).ToArray();
        if (own.Length == 0) return new(Review: "责任矩阵里没找到我方所在列");
        var others = parties.Where(x => !x.Own && Regex.IsMatch(x.Mark, "^(responsible|r|lead)$")).ToArray();
        var lead = own.Where(x => Regex.IsMatch(x.Mark, "^(responsible|r|lead)$")).ToArray();
        var support = own.Where(x => Regex.IsMatch(x.Mark, "^(provide req(?:uirements?)?|support|c|comply with req(?:uirements?)?)$")).ToArray();
        static string Evidence(IEnumerable<string> names) => "责任矩阵 · " + string.Join("、", names.Select(x => x + " 列"));
        if (lead.Length > 0) return new("bidder", Evidence(lead.Select(x => x.Name)), others.Length > 0 ? ["共同负责"] : null,
            Reason: others.Length > 0 ? "其他共同负责方：" + string.Join("、", others.Select(x => x.Name)) : null);
        if (support.Length > 0) return new("bidder", Evidence(support.Select(x => x.Name)), ["配合"], Review: "责任矩阵标明我方配合，需确认配合范围");
        if (own.All(x => Regex.IsMatch(x.Mark, "^(nil|n/?a|[-–—]|)$")) && others.Length > 0)
            return new(others.All(x => Regex.IsMatch(PartyName(x.Name), "^(principal|owner|company)$")) ? "owner" : "other",
                Evidence(others.Select(x => x.Name)), Excluded: string.Join("、", others.Select(x => x.Name)) + " 负责");
        return new(Evidence: Evidence(own.Select(x => x.Name)), Review: "责任矩阵里我方责任尚不明确");
    }

    private sealed record ResponsibilityTable(ExtractedRow Header, ExtractedRow[] Body, int[] Parties, bool Narrative);
    private static ResponsibilityTable? FindResponsibilityTable(IReadOnlyList<ExtractedRow> rows)
    {
        var header = rows.FirstOrDefault(row => Columns(row.Cells, PartyColumn).Count() >= 2 &&
            (Columns(row.Cells, "^(?:item description|description|activity|task|scope|compliance requirement)$").Any() ||
                Columns(row.Cells, Responsibility).Count() >= 2));
        if (header is null) return null;
        var parties = Columns(header.Cells, PartyColumn).ToArray();
        var body = rows.Where(x => x.Number > header.Number).ToArray();
        var marks = body.SelectMany(x => parties.Select(i => Cell(x.Cells, i))).Where(x => x.Length > 0).ToArray();
        var fewMarks = marks.Count(Mark.IsMatch) < marks.Length / 2d;
        var narrative = fewMarks && parties.Count(i => Responsibility.IsMatch(Cell(header.Cells, i))) >= 2;
        return narrative || !fewMarks ? new(header, body, parties, narrative) : null;
    }

    internal static bool IsResponsibilityTable(IReadOnlyList<ExtractedRow> rows) => FindResponsibilityTable(rows) != null;

    private static void ReadResponsibility(ResponsibilityTable table, string? sheet, string[] aliases, HashSet<int> consumed,
        Action<int, string, string?, Decision> add)
    {
        var (header, body, parties, narrative) = table;
        var labels = Columns(header.Cells, @"^(?:item description|description|activity|task|scope|compliance requirement|requirement|work item|item(?: no\.?)?)$").ToArray();
        if (labels.Length == 0) labels = Enumerable.Range(0, parties[0]).ToArray();
        var comments = Columns(header.Cells, "^comments?$").ToArray();
        var section = sheet;
        var names = aliases.Select(PartyName).Where(x => x.Length > 0).ToHashSet();
        consumed.Add(header.Number);
        foreach (var row in body)
        {
            var descriptionParts = labels.Select(i => Cell(row.Cells, i)).Where(x => x.Length > 0).ToArray();
            var description = string.Join(" · ", descriptionParts);
            var responsibilities = parties.Select(i => (Name: Cell(header.Cells, i), Mark: Cell(row.Cells, i))).ToArray();
            var comment = string.Join(" · ", comments.Select(i => Cell(row.Cells, i)).Where(x => x.Length > 0));
            var hasMark = responsibilities.Any(x => x.Mark.Length > 0);
            if (description.Length == 0 && !hasMark) continue;
            if (sheet != null && labels.Length > 0 && Regex.IsMatch(Cell(header.Cells, labels[0]), @"^item no\.?$", RegexOptions.IgnoreCase) &&
                descriptionParts.Length == 1 && Cell(row.Cells, labels[0]).Length > 0 &&
                !Regex.IsMatch(Cell(row.Cells, labels[0]), @"^\d") && comment.Length == 0 && !hasMark)
            {
                section = sheet + " · " + description;
            }
            else if (narrative && hasMark)
            {
                for (var index = 0; index < responsibilities.Length; index++)
                {
                    foreach (var value in responsibilities[index].Mark.Split('\n', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries))
                    {
                        var isMark = Mark.IsMatch(value);
                        if (isMark && !Regex.IsMatch(value, "^(?:responsible|r|lead|provide req|comply with req|support|c$)", RegexOptions.IgnoreCase)) continue;
                        var annotated = responsibilities.Select((entry, i) => (entry.Name, i == index ? isMark ? value : "Responsible" : "")).ToArray();
                        add(row.Number, Join(description, isMark ? "" : value), section, DecideParties(annotated, names));
                    }
                }
            }
            else add(row.Number, Join(description, comment), section, DecideParties(responsibilities, names));
            consumed.Add(row.Number);
        }
    }

    private static void SegmentDocxTables(ExtractedPage page, string[] aliases, List<RuleSection> sections, List<Clause> clauses)
    {
        if (page.Tables is null) return;
        RuleSection? section = null;
        foreach (var table in page.Tables)
        {
            var matrix = FindResponsibilityTable(table.Rows);
            if (matrix is null) continue;
            ReadResponsibility(matrix, null, aliases, [], (number, text, _, decision) =>
            {
                if (section is null)
                {
                    section = new RuleSection("（文首）", null, page.Page);
                    sections.Add(section);
                }
                clauses.Add(new Clause(text, page.Page, section, $"表 {table.Number} · 第 {number} 行", decision));
            });
        }
    }

    private sealed record TableFields(int Description, int Document, int Unit, int Requirement, int[] Options, int[] Comments, IReadOnlyList<string> Labels);

    private static void SegmentWorksheet(ExtractedPage page, bool includeGeneric, string[] aliases,
        List<RuleSection> sections, List<Clause> clauses)
    {
        var sheet = page.Sheet!;
        var rows = page.Rows!.OrderBy(x => x.Number).ToArray();
        var sectionMap = new Dictionary<string, RuleSection>();
        RuleSection GetSection(string title)
        {
            if (!sectionMap.TryGetValue(title, out var section))
            {
                section = new RuleSection(title, SectionNumber(title), page.Page);
                sectionMap.Add(title, section);
                sections.Add(section);
            }
            return section;
        }
        GetSection(sheet);
        var output = new List<(int Row, Clause Clause)>();
        var consumed = new HashSet<int>();
        void Add(int number, string text, string section, Decision? decision = null)
        {
            output.Add((number, new Clause(text, page.Page, GetSection(section), $"{sheet} · 第 {number} 行", decision)));
        }

        var matrix = FindResponsibilityTable(rows);
        if (matrix != null)
            ReadResponsibility(matrix, sheet, aliases, consumed, (number, text, section, decision) =>
                Add(number, text, section ?? sheet, decision));

        TableFields? fields = null;
        var currentSection = sheet;
        int? attachment = null;
        foreach (var row in rows.Where(x => !consumed.Contains(x.Number)))
        {
            var cells = row.Cells;
            var description = Columns(cells, "^description$").FirstOrDefault(-1);
            var document = Columns(cells, "^document$").FirstOrDefault(-1);
            var unit = Columns(cells, "^units?$").FirstOrDefault(-1);
            var requirement = Columns(cells, "^requirements?$").FirstOrDefault(-1);
            var options = Columns(cells, @"^option\s*\d+\b").ToArray();
            var response = Columns(cells, @"^(?:response|answer)(?:\s*\(.+\))?$").Any();
            var comments = Columns(cells, @"^(?:comments?|response|answer)(?:\s*\(.+\))?$").ToArray();
            if (description >= 0 && ((document >= 0 && cells.Any(x => Regex.IsMatch(x, @"^submitted\b", RegexOptions.IgnoreCase))) ||
                (document < 0 && (options.Length > 0 || response || (unit >= 0 && requirement >= 0) || (requirement >= 0 && comments.Length > 0)))))
            {
                fields = new(description, document, unit, requirement, options, comments, cells);
                attachment = null;
                continue;
            }
            var nonempty = cells.Where(x => x.Length > 0).ToArray();
            if (nonempty.Length == 0) continue;
            var rowText = string.Join(" | ", nonempty);
            var numbered = Regex.IsMatch(nonempty[0], @"^B\.\d+\.\d+(?:\.\d+)*\.?$", RegexOptions.IgnoreCase);
            var title = Regex.IsMatch(nonempty[0], @"^B\.\d+\.\d+(?:\.\d+)*(?:[\s.:–—-]|$)", RegexOptions.IgnoreCase) &&
                (nonempty.Length == 1 || (numbered && nonempty.Length == 2 && nonempty[1].Length < 100));
            var mergedTitle = row.Heading && nonempty.Length == 1 && nonempty[0].Length < 100 &&
                !Regex.IsMatch(nonempty[0], "[?.!。？！]$") &&
                !Regex.IsMatch(nonempty[0], @"^(?:please|provide|describe|specify|identify|submit|confirm|list)\b", RegexOptions.IgnoreCase);
            if (title || (mergedTitle && fields is null))
            {
                currentSection = sheet + " · " + string.Join(' ', nonempty);
                continue;
            }
            if (fields?.Document >= 0)
            {
                var file = Cell(cells, fields.Document);
                var detail = Cell(cells, fields.Description);
                if (file.Length > 0)
                {
                    attachment = output.Count;
                    Add(row.Number, Join(file, detail), currentSection, new(Type: "attachment"));
                    continue;
                }
                if (detail.Length > 0 && attachment is int index)
                {
                    var saved = output[index];
                    output[index] = (saved.Row, saved.Clause with { Text = Join(saved.Clause.Text, detail) });
                    continue;
                }
            }
            else if (fields != null && Cell(cells, fields.Description).Length > 0)
            {
                if (mergedTitle)
                {
                    currentSection = sheet + " · " + Cell(cells, fields.Description);
                    continue;
                }
                var unitText = Cell(cells, fields.Unit);
                var required = Cell(cells, fields.Requirement);
                var optionNames = fields.Options.Select(i => Cell(fields.Labels, i)).ToArray();
                var qualifiers = fields.Options.Concat(fields.Comments).Where(i => Cell(cells, i).Length > 0)
                    .Select(i => Cell(fields.Labels, i) + ": " + Cell(cells, i));
                var text = Join(new[]
                {
                    Cell(cells, fields.Description), unitText.Length > 0 ? "Units: " + unitText : "",
                    required.Length > 0 ? "Requirement: " + required : "",
                    optionNames.Length > 1 ? "分方案填报：" + string.Join(" / ", optionNames) : ""
                }.Concat(qualifiers).ToArray());
                var auto = Regex.IsMatch(rowText, @"calculated automatically|(?:supplier|respondent|tenderer)\s+(?:is\s+)?not to fill (?:out|in)", RegexOptions.IgnoreCase);
                Add(row.Number, text, currentSection, new(Tags: optionNames.Length > 1 ? ["分方案填报"] : null,
                    Type: required.Trim().Length > 0 ? "confirmation" : "fill", Excluded: auto ? "自动计算，无需供应商填报" : null));
                continue;
            }
            if (includeGeneric && Regex.IsMatch(rowText, "[A-Za-z一-龥]")) Add(row.Number, rowText, currentSection);
        }
        clauses.AddRange(output.OrderBy(x => x.Row).Select(x => x.Clause));
    }
    private static string Join(params string[] values) => string.Join(" · ", values.Where(x => x.Length > 0));
}
