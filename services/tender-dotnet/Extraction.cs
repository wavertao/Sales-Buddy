using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Xml;
using System.Xml.Linq;
using UglyToad.PdfPig;
using UglyToad.PdfPig.DocumentLayoutAnalysis.TextExtractor;

namespace TenderDotnet;

public sealed record SourceFile(string Path, byte[] Bytes);
public sealed record ExtractionOptions(int MaxPages = 600, int MinChars = 40);
public sealed record ExtractionResult(IReadOnlyList<ExtractedFile> Files, int Skipped);
public sealed record ExtractedFile(string Path, string Name, string Status, int TotalPages,
    IReadOnlyList<ExtractedPage> Pages, IReadOnlyList<string> Notes);
public sealed record ExtractedPage(int Page, string Text, string? Sheet = null,
    IReadOnlyList<ExtractedRow>? Rows = null, IReadOnlyList<ExtractedTable>? Tables = null);
public sealed record ExtractedRow(int Number, IReadOnlyList<string> Cells, bool Heading = false);
public sealed record ExtractedTable(int Number, IReadOnlyList<ExtractedRow> Rows);

public static class Extractor
{
    private const int MaxArchiveFiles = 80;
    private const int MaxArchiveDepth = 3;
    private const int MaxTopLevelFileBytes = 120 * 1024 * 1024;
    private const int MaxFileBytes = 64 * 1024 * 1024;
    private const int MaxExpandedBytes = 256 * 1024 * 1024;
    private const int MaxXmlCharacters = 16 * 1024 * 1024;
    private const int SheetCharacterBudget = 1_000_000;
    private const int PseudoPageSize = 3000;
    private static readonly Regex SheetPath = new(@"^xl/worksheets/sheet([0-9]+)\.xml$");
    private static readonly Regex HeadingStyle = new(@"^(?:heading|标题)\s*[1-6]$", RegexOptions.IgnoreCase);
    private static readonly Regex Whitespace = new(@"\s+");
    private static readonly Regex MergedHeading = new(@"^([A-Z]+)([0-9]+):([A-Z]+)\2$");
    private static readonly Regex TableToken = new(@"\u0002TABLE([0-9]+)\u0002");
    private static readonly Regex HasWords = new(@"[A-Za-z一-龥]");

    public static ExtractionResult Extract(IReadOnlyList<SourceFile> files, ExtractionOptions? options = null,
        CancellationToken cancellationToken = default)
    {
        options ??= new ExtractionOptions();
        ArgumentOutOfRangeException.ThrowIfLessThan(options.MaxPages, 1);
        ArgumentOutOfRangeException.ThrowIfNegative(options.MinChars);
        var state = new ExtractionState(options, cancellationToken);
        // Match Sales-Buddy: retain the original path when both an expanded file and its ZIP are present.
        foreach (var file in files.OrderBy(file => file.Path.EndsWith(".zip", StringComparison.OrdinalIgnoreCase)))
        {
            state.Read(file, 0);
        }
        return new ExtractionResult(state.Files, state.Skipped);
    }

    internal static async Task<ExtractionResult> ExtractStagedAsync(IReadOnlyList<StagedTenderFile> files,
        ExtractionOptions options, Action<int> reportProgress, CancellationToken cancellationToken)
    {
        var state = new ExtractionState(options, cancellationToken);
        var completed = 0;
        foreach (var file in files.OrderBy(file => file.Path.EndsWith(".zip", StringComparison.OrdinalIgnoreCase)))
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (IsMetadataPath(file.Path))
                state.Skip();
            else
                state.Read(new SourceFile(file.Path, await File.ReadAllBytesAsync(file.DiskPath, cancellationToken)), 0);
            reportProgress(++completed);
        }
        return new ExtractionResult(state.Files, state.Skipped);
    }

    internal static bool IsMetadataPath(string path)
    {
        var parts = path.Replace('\\', '/').Split('/');
        var name = parts[^1];
        return parts.Any(part => part.StartsWith('.') || part.StartsWith("~$", StringComparison.Ordinal) ||
            part.Equals("__MACOSX", StringComparison.OrdinalIgnoreCase) ||
            part.Equals("Thumbs.db", StringComparison.OrdinalIgnoreCase) ||
            part.Equals("desktop.ini", StringComparison.OrdinalIgnoreCase)) ||
            name.Equals("目录.txt", StringComparison.OrdinalIgnoreCase) ||
            name.EndsWith(".partial", StringComparison.OrdinalIgnoreCase);
    }

    private sealed class ExtractionState(ExtractionOptions options, CancellationToken cancellationToken)
    {
        private readonly HashSet<string> hashes = new(StringComparer.Ordinal);
        private long expandedBytes;

        public List<ExtractedFile> Files { get; } = [];
        public int Skipped { get; private set; }

        public void Skip() => Skipped++;

        public void Read(SourceFile file, int depth)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var path = file.Path.Replace('\\', '/');
            var ext = Path.GetExtension(path).ToLowerInvariant();
            try
            {
                if (IsMetadataPath(path))
                {
                    Skip();
                    return;
                }

                var maxFileBytes = depth == 0 ? MaxTopLevelFileBytes : MaxFileBytes;
                if (file.Bytes.Length > maxFileBytes)
                {
                    Add(path, "error", $"文件超过 {maxFileBytes / (1024 * 1024)} MiB 上限");
                    return;
                }

                if (ext == ".zip")
                {
                    ReadArchive(path, file.Bytes, depth);
                    return;
                }

                if (!hashes.Add(Convert.ToHexString(SHA256.HashData(file.Bytes))))
                {
                    Skipped++;
                    return;
                }

                var notes = new List<string>();
                var status = "ok";
                IReadOnlyList<ExtractedPage> pages;
                int totalPages;
                if (ext == ".pdf")
                {
                    (pages, totalPages, status) = ReadPdf(file.Bytes, options, notes, cancellationToken);
                }
                else
                {
                    switch (ext)
                    {
                        case ".docx":
                            pages = ReadDocx(file.Bytes, cancellationToken);
                            break;
                        case ".xlsx":
                        case ".xlsm":
                            pages = ReadWorkbook(file.Bytes, notes, cancellationToken);
                            break;
                        case ".doc":
                            pages = PseudoPages(ReadLegacyDoc(file.Bytes, cancellationToken));
                            notes.Add("旧版 .doc 为粗提取，建议另存为 .docx 再解析");
                            break;
                        case ".txt":
                        case ".md":
                        case ".csv":
                            var text = Encoding.UTF8.GetString(file.Bytes);
                            pages = PseudoPages(text);
                            break;
                        default:
                            Add(path, "unsupported", $"不支持 .{(ext.Length == 0 ? "无扩展名" : ext[1..])} 格式");
                            return;
                    }

                    totalPages = pages.Count;
                    if (!pages.Any(page => !string.IsNullOrWhiteSpace(page.Text) || page.Tables?.Count > 0))
                        notes.Add("文件里没有文字内容");
                }

                Files.Add(new ExtractedFile(path, Path.GetFileName(path), status, totalPages, pages, notes));
            }
            catch (Exception exception) when (exception is not (OperationCanceledException or OutOfMemoryException))
            {
                Add(path, "error", "读取失败，文件可能已损坏或格式不受支持");
            }
        }

        private void ReadArchive(string path, byte[] bytes, int depth)
        {
            if (depth >= MaxArchiveDepth)
            {
                Add(path, "error", $"压缩包嵌套超过 {MaxArchiveDepth} 层");
                return;
            }

            using var archive = OpenZip(bytes);
            var beforeFiles = Files.Count;
            var beforeSkipped = Skipped;
            var entryCount = 0;

            foreach (var entry in archive.Entries)
            {
                cancellationToken.ThrowIfCancellationRequested();
                var raw = entry.FullName.Replace('\\', '/');
                if (raw.EndsWith('/')) continue;
                if (++entryCount > MaxArchiveFiles)
                {
                    Add(path, "error", $"压缩包只读取前 {MaxArchiveFiles} 个文件");
                    break;
                }

                if (raw.StartsWith('/') || raw.Contains(':') || raw.Any(char.IsControl) ||
                    raw.Split('/').Any(part => part is ".." or "." or ""))
                {
                    Add(path, "error", "压缩包含无效的内部路径");
                    continue;
                }

                if (IsMetadataPath(raw))
                {
                    Skip();
                    continue;
                }

                var inner = $"{path}/{raw}";
                if (entry.Length > MaxFileBytes)
                {
                    Add(inner, "error", "解压文件超过 64 MiB 上限");
                    continue;
                }

                if (entry.Length > MaxExpandedBytes - expandedBytes)
                {
                    Add(path, "error", "本次解压总量超过 256 MiB 上限");
                    break;
                }

                try
                {
                    using var input = entry.Open();
                    using var output = new MemoryStream();
                    var buffer = new byte[81920];
                    int count;
                    while ((count = input.Read(buffer)) != 0)
                    {
                        cancellationToken.ThrowIfCancellationRequested();
                        expandedBytes += count;
                        if (output.Length + count > entry.Length || expandedBytes > MaxExpandedBytes)
                            throw new InvalidDataException("解压结果超过文件声明大小或安全上限");
                        output.Write(buffer, 0, count);
                    }

                    if (output.Length != entry.Length)
                        throw new InvalidDataException("解压结果与文件声明大小不一致");
                    Read(new SourceFile(inner, output.ToArray()), depth + 1);
                }
                catch (Exception exception) when (exception is InvalidDataException or IOException)
                {
                    Add(inner, "error", "读取失败，解压结果无效或超过安全上限");
                }
            }

            if (Files.Count == beforeFiles && Skipped == beforeSkipped)
                Add(path, "unsupported", "压缩包内没有可解析的文件");
        }

        private void Add(string path, string status, string note) =>
            Files.Add(new ExtractedFile(path, Path.GetFileName(path), status, 0, [], [note]));
    }

    private static (IReadOnlyList<ExtractedPage> Pages, int Total, string Status) ReadPdf(byte[] bytes,
        ExtractionOptions options, List<string> notes, CancellationToken cancellationToken)
    {
        using var document = PdfDocument.Open(bytes);
        var total = document.NumberOfPages;
        var count = Math.Min(options.MaxPages, total);
        if (total > count) notes.Add($"共 {total} 页，按规则只读前 {count} 页");

        var pages = new List<ExtractedPage>(count);
        var textPages = 0;
        for (var page = 1; page <= count; page++)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var text = ContentOrderTextExtractor.GetText(document.GetPage(page));
            if (text.Count(character => !char.IsWhiteSpace(character)) >= options.MinChars)
                textPages++;
            pages.Add(new ExtractedPage(page, text));
        }

        if (count > 0 && textPages == 0)
        {
            notes.Add("没有文字层（扫描件），需 OCR 后再解析");
            return (pages, total, "scanned");
        }

        if (textPages < count * 0.6)
        {
            notes.Add($"{count - textPages} 页没有文字层（图纸或扫描页）");
            return (pages, total, "partial_scanned");
        }

        return (pages, total, "ok");
    }

    private static ZipArchive OpenZip(byte[] bytes) => new(new MemoryStream(bytes, writable: false), ZipArchiveMode.Read);

    private static XmlReader OpenXml(ZipArchiveEntry entry)
    {
        var settings = new XmlReaderSettings
        {
            CloseInput = true,
            DtdProcessing = DtdProcessing.Prohibit,
            MaxCharactersInDocument = MaxXmlCharacters,
            XmlResolver = null
        };
        return XmlReader.Create(entry.Open(), settings);
    }

    private static XElement? ReadXml(ZipArchive archive, string path)
    {
        var entry = archive.GetEntry(path);
        if (entry is null) return null;
        using var reader = OpenXml(entry);
        return XElement.Load(reader, LoadOptions.PreserveWhitespace);
    }

    private static IEnumerable<XElement> Children(XElement? element, string name) =>
        element?.Elements().Where(child => child.Name.LocalName == name) ?? [];

    private static XElement? Child(XElement? element, string name) => Children(element, name).FirstOrDefault();

    private static string? Attribute(XElement? element, string name) =>
        element?.Attributes().FirstOrDefault(attribute => attribute.Name.LocalName == name)?.Value;

    private static string RichText(XElement? element) => string.Concat(Children(element, "t").Select(text => text.Value)
        .Concat(Children(element, "r").SelectMany(run => Children(run, "t")).Select(text => text.Value)));

    private static IReadOnlyList<ExtractedPage> ReadWorkbook(byte[] bytes, List<string> notes,
        CancellationToken cancellationToken)
    {
        using var archive = OpenZip(bytes);
        var strings = Children(ReadXml(archive, "xl/sharedStrings.xml"), "si").Select(RichText).ToArray();
        var sheets = Children(Child(ReadXml(archive, "xl/workbook.xml"), "sheets"), "sheet").ToArray();
        var relationshipElements = Children(ReadXml(archive, "xl/_rels/workbook.xml.rels"), "Relationship");
        var relationships = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var relationship in relationshipElements)
        {
            var id = Attribute(relationship, "Id");
            var target = Attribute(relationship, "Target");
            if (id is null || target is null || Attribute(relationship, "TargetMode") == "External") continue;
            var resolved = NormalizePartPath(target);
            if (resolved is not null) relationships.TryAdd(id, resolved);
        }

        var sheetFiles = archive.Entries.Select(entry => (Entry: entry, Match: SheetPath.Match(entry.FullName)))
            .Where(pair => pair.Match.Success)
            .OrderBy(pair => int.TryParse(pair.Match.Groups[1].Value, out var index) ? index : int.MaxValue)
            .Select(pair => pair.Entry.FullName).ToArray();
        var pages = new List<ExtractedPage>();
        var numericRows = 0;
        var rowSlotsRemaining = 2_000_000;
        var sheetCount = sheets.Length == 0 ? sheetFiles.Length : sheets.Length;
        for (var index = 0; index < sheetCount; index++)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var sheet = sheets.ElementAtOrDefault(index);
            var name = Attribute(sheet, "name") ?? $"Sheet{index + 1}";
            var id = Attribute(sheet, "id");
            var part = id is not null && relationships.TryGetValue(id, out var target)
                ? target
                : sheetFiles.ElementAtOrDefault(index);
            var entry = part is null ? null : archive.GetEntry(part);
            if (entry is null) continue;

            var rows = ReadWorksheet(entry, strings, name, notes, ref rowSlotsRemaining, cancellationToken);
            var lines = new List<string> { $"【{name}】" };
            foreach (var row in rows)
            {
                var line = string.Join(" | ", row.Cells.Where(cell => cell.Length > 0));
                if (line.Length == 0) continue;
                if (HasWords.IsMatch(line)) lines.Add(line);
                else numericRows++;
            }
            pages.Add(new ExtractedPage(index + 1, string.Join('\n', lines), name, rows));
            if (rowSlotsRemaining <= 0) break;
        }

        if (numericRows > 200) notes.Add($"跳过 {numericRows} 行纯数字数据");
        return pages;
    }

    private static string? NormalizePartPath(string target)
    {
        if (target.Contains(':') || target.Contains('\\')) return null;
        var path = target.StartsWith('/') ? target[1..] : "xl/" + target;
        var parts = new List<string>();
        foreach (var part in path.Split('/', StringSplitOptions.RemoveEmptyEntries))
        {
            if (part == "..")
            {
                if (parts.Count == 0) return null;
                parts.RemoveAt(parts.Count - 1);
            }
            else if (part != ".") parts.Add(part);
        }
        return string.Join('/', parts);
    }

    private static List<ExtractedRow> ReadWorksheet(ZipArchiveEntry entry, string[] strings, string name,
        List<string> notes, ref int rowSlotsRemaining, CancellationToken cancellationToken)
    {
        using var reader = OpenXml(entry);
        var rows = new List<ExtractedRow>();
        var lastRow = 0;
        var characters = 0;
        var headingRows = new HashSet<int>();
        while (reader.Read())
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (reader.NodeType != XmlNodeType.Element) continue;
            if (reader.LocalName == "mergeCell")
            {
                var match = MergedHeading.Match(reader.GetAttribute("ref") ?? "");
                if (match.Success && match.Groups[1].Value != match.Groups[3].Value &&
                    int.TryParse(match.Groups[2].Value, out var headingRow))
                    headingRows.Add(headingRow);
            }
            if (reader.LocalName != "row") continue;

            XElement row;
            using (var subtree = reader.ReadSubtree())
                row = XElement.Load(subtree, LoadOptions.PreserveWhitespace);
            characters += row.ToString(SaveOptions.DisableFormatting).Length;
            if (characters > SheetCharacterBudget && rows.Count > 0)
            {
                notes.Add($"工作表「{name}」过大（多为原始数据），只读了开头部分");
                break;
            }

            var cells = new List<string>();
            foreach (var cell in Children(row, "c"))
            {
                var column = ColumnIndex(Attribute(cell, "r")) ?? cells.Count;
                if (column >= 16384) continue;
                while (cells.Count <= column) cells.Add("");
                var raw = Child(cell, "v")?.Value ?? "";
                var value = Attribute(cell, "t") switch
                {
                    "s" => int.TryParse(raw, out var stringIndex) && stringIndex >= 0 && stringIndex < strings.Length
                        ? strings[stringIndex] : "",
                    "inlineStr" => RichText(Child(cell, "is")),
                    _ => raw
                };
                cells[column] = Whitespace.Replace(value, " ").Trim();
            }

            rowSlotsRemaining -= Math.Max(1, cells.Count);
            if (rowSlotsRemaining <= 0)
            {
                notes.Add($"工作表「{name}」达到工作簿单元格读取上限");
                break;
            }

            lastRow = int.TryParse(Attribute(row, "r"), out var number) && number > 0 ? number : lastRow + 1;
            rows.Add(new ExtractedRow(lastRow, cells));
        }

        for (var index = 0; index < rows.Count; index++)
            if (headingRows.Contains(rows[index].Number))
                rows[index] = rows[index] with { Heading = true };
        return rows;
    }

    private static int? ColumnIndex(string? address)
    {
        if (string.IsNullOrEmpty(address)) return null;
        var index = 0;
        var count = 0;
        foreach (var character in address)
        {
            if (character is < 'A' or > 'Z') break;
            if (count == 3) return 16384;
            index = index * 26 + character - 'A' + 1;
            count++;
        }

        return count > 0 && count < address.Length ? index - 1 : null;
    }

    private static IReadOnlyList<ExtractedPage> ReadDocx(byte[] bytes, CancellationToken cancellationToken)
    {
        using var archive = OpenZip(bytes);
        var document = ReadXml(archive, "word/document.xml") ?? throw new InvalidDataException("缺少 Word 正文");
        var body = Child(document, "body") ?? throw new InvalidDataException("缺少 Word 正文");
        var styles = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var paragraphStyles = new Dictionary<string, XElement>(StringComparer.OrdinalIgnoreCase);
        foreach (var style in Children(ReadXml(archive, "word/styles.xml"), "style"))
        {
            var id = Attribute(style, "styleId");
            if (id is null) continue;
            paragraphStyles.TryAdd(id, style);
            var name = Attribute(Child(style, "name"), "val") ?? "";
            if (HeadingStyle.IsMatch(name)) styles.Add(id);
        }

        var numbering = ReadXml(archive, "word/numbering.xml");
        var numberedStyles = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        foreach (var level in numbering?.Descendants().Where(element => element.Name.LocalName == "lvl") ?? [])
        {
            var name = Attribute(Child(level, "pStyle"), "val");
            if (name is not null && int.TryParse(Attribute(level, "ilvl"), out var depth))
                numberedStyles[name] = depth;
        }

        string ParagraphText(XElement paragraph, ref int listDepth)
        {
            var properties = Child(paragraph, "pPr");
            var style = Attribute(Child(properties, "pStyle"), "val") ?? "";
            var value = WordText(paragraph);
            if (styles.Contains(style) || HeadingStyle.IsMatch(style))
            {
                listDepth = -1;
                return "\n\u0001" + value;
            }

            var depth = WordListDepth(properties, style, paragraphStyles, numberedStyles);
            if (depth is < 0 or > 4)
            {
                if (!string.IsNullOrWhiteSpace(value)) listDepth = -1;
                return value;
            }

            // Skipped nesting levels create empty parent list items in the reference HTML.
            var markers = string.Concat(Enumerable.Repeat("\n- ", Math.Max(1, depth - listDepth)));
            listDepth = depth;
            return markers + value;
        }

        var text = new StringBuilder();
        var tables = new Dictionary<int, ExtractedTable>();
        var tableNumber = 0;
        var bodyListDepth = -1;
        foreach (var block in body.Elements())
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (block.Name.LocalName == "tbl")
            {
                bodyListDepth = -1;
                tableNumber++;
                IEnumerable<string> CellParagraphs(XElement cell)
                {
                    var listDepth = -1;
                    foreach (var paragraph in Children(cell, "p"))
                        yield return ParagraphText(paragraph, ref listDepth);
                }

                var rows = Children(block, "tr").Select((row, index) =>
                    new ExtractedRow(index + 1, WordTableCells(row, CellParagraphs))).ToArray();
                if (RuleEngine.IsResponsibilityTable(rows))
                {
                    tables.Add(tableNumber, new ExtractedTable(tableNumber, rows));
                    text.Append('\u0002').Append("TABLE").Append(tableNumber).Append('\u0002').Append('\n');
                }
                else
                {
                    foreach (var row in Children(block, "tr"))
                    {
                        foreach (var cell in Children(row, "tc"))
                        {
                            foreach (var paragraph in CellParagraphs(cell))
                                text.Append(paragraph).Append('\n');
                            text.Append(" | ");
                        }
                        text.Append('\n');
                    }
                    text.Append('\n');
                }
            }
            else if (block.Name.LocalName == "p")
            {
                text.Append(ParagraphText(block, ref bodyListDepth)).Append('\n');
            }
        }

        var pages = PseudoPages(Regex.Replace(text.ToString(), @"\n{3,}", "\n\n"));
        return pages.Select(page =>
        {
            var anchored = new List<ExtractedTable>();
            var prose = TableToken.Replace(page.Text, match =>
            {
                if (!int.TryParse(match.Groups[1].Value, out var number) || !tables.TryGetValue(number, out var table))
                    return match.Value;
                anchored.Add(table);
                return "";
            });
            return page with { Text = prose, Tables = anchored.Count == 0 ? null : anchored };
        }).ToArray();
    }

    private static int WordListDepth(XElement? properties, string style,
        IReadOnlyDictionary<string, XElement> styles, IReadOnlyDictionary<string, int> numberedStyles)
    {
        var numbering = Child(properties, "numPr");
        var direct = Attribute(Child(numbering, "numId"), "val");
        if (direct == "0") return -1;
        if (direct is not null && int.TryParse(Attribute(Child(numbering, "ilvl"), "val"), out var directDepth))
            return directDepth;

        var visited = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        while (style.Length > 0 && visited.Add(style))
        {
            if (numberedStyles.TryGetValue(style, out var styleDepth)) return styleDepth;
            if (!styles.TryGetValue(style, out var definition)) break;
            numbering = Child(Child(definition, "pPr"), "numPr");
            var inherited = Attribute(Child(numbering, "numId"), "val");
            if (inherited == "0") return -1;
            if (inherited is not null)
                return int.TryParse(Attribute(Child(numbering, "ilvl"), "val"), out var depth) ? depth : 0;
            style = Attribute(Child(definition, "basedOn"), "val") ?? "";
        }
        return direct is null ? -1 : 0;
    }

    private static IReadOnlyList<string> WordTableCells(XElement row, Func<XElement, IEnumerable<string>> paragraphText)
    {
        var cells = new List<string>();
        foreach (var cell in Children(row, "tc"))
        {
            cells.Add(Regex.Replace(string.Join('\n', paragraphText(cell)), @"\n{3,}", "\n\n").Trim());
            var spanText = Attribute(Child(Child(cell, "tcPr"), "gridSpan"), "val");
            if (!int.TryParse(spanText, out var span)) continue;
            for (var offset = 1; offset < Math.Min(256, span); offset++)
                cells.Add("");
        }
        return cells;
    }

    private static string WordText(XElement paragraph) => string.Concat(paragraph.Descendants().Select(element =>
        element.Name.LocalName switch
        {
            "t" => element.Value,
            "tab" => "\t",
            "br" or "cr" => "\n",
            _ => ""
        }));

    private static string ReadLegacyDoc(byte[] bytes, CancellationToken cancellationToken)
    {
        var text = new StringBuilder();
        var run = new StringBuilder();
        var nonWhitespace = 0;
        void Flush()
        {
            if (nonWhitespace >= 6) text.Append(run).Append('\n');
            run.Clear();
            nonWhitespace = 0;
        }

        for (var index = 0; index + 1 < bytes.Length; index += 2)
        {
            if ((index & 0xffff) == 0) cancellationToken.ThrowIfCancellationRequested();
            var value = (char)(bytes[index] | bytes[index + 1] << 8);
            if (value is >= ' ' and < '\u007f' or '\r' or '\t' or
                >= '\u4e00' and <= '\u9fa5' or >= '\u3000' and <= '\u303f' or >= '\uff00' and <= '\uffef' or
                '—' or '…' or '“' or '”' or '‘' or '’' or '★' or '▲')
            {
                run.Append(value == '\r' ? '\n' : value);
                if (!char.IsWhiteSpace(value)) nonWhitespace++;
            }
            else Flush();
        }

        Flush();
        return text.ToString();
    }

    private static List<ExtractedPage> PseudoPages(string input)
    {
        var pages = new List<ExtractedPage>();
        var text = new StringBuilder();
        foreach (var line in input.Split('\n'))
        {
            var value = line.TrimEnd('\r');
            if (text.Length > 0 && text.Length + value.Length > PseudoPageSize)
            {
                pages.Add(new ExtractedPage(pages.Count + 1, text.ToString()));
                text.Clear();
            }
            text.Append(value).Append('\n');
        }

        var last = text.ToString();
        if (!string.IsNullOrWhiteSpace(last)) pages.Add(new ExtractedPage(pages.Count + 1, last));
        return pages;
    }
}
