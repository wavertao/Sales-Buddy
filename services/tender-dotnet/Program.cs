using System.Text.Json;
using Microsoft.AspNetCore.Http.Features;
using TenderDotnet;

const long packageLimit = 400L * 1024 * 1024;
const long fileLimit = 120L * 1024 * 1024;
const int fileCountLimit = 60;

var builder = WebApplication.CreateBuilder(args);
if (string.IsNullOrWhiteSpace(builder.Configuration["urls"]))
    builder.WebHost.UseUrls("http://127.0.0.1:5088");
builder.WebHost.ConfigureKestrel(options =>
    options.Limits.MaxRequestBodySize = packageLimit + 4 * 1024 * 1024);
builder.Services.Configure<FormOptions>(options =>
{
    options.MultipartBodyLengthLimit = packageLimit;
    options.ValueLengthLimit = 4 * 1024 * 1024;
});
builder.Services.AddHttpClient<TenderModel>(client => client.Timeout = Timeout.InfiniteTimeSpan);

builder.Services.AddSingleton<TenderUploadJobs>();
builder.Services.AddHostedService(services => services.GetRequiredService<TenderUploadJobs>());

var app = builder.Build();
TenderUploads.MapRoutes(app);
app.MapGet("/health", () => Results.Ok(new { ok = true, runtime = Environment.Version.ToString() }));
app.MapPost("/v1/extract", (HttpRequest request, TenderModel model, CancellationToken token) =>
    Process(request, model, false, token));
app.MapPost("/v1/parse", (HttpRequest request, TenderModel model, CancellationToken token) =>
    Process(request, model, true, token));
app.Run();

async Task<IResult> Process(HttpRequest request, TenderModel model, bool analyze, CancellationToken token)
{
    if (request.Headers["X-Tender-Request"] != "1")
        return Problem(400, "请求缺少 X-Tender-Request: 1");
    if (!request.HasFormContentType)
        return Problem(400, "请使用 multipart/form-data 上传文件");

    try
    {
        var form = await request.ReadFormAsync(token);
        var uploads = form.Files.GetFiles("files");
        if (uploads.Count is 0 or > fileCountLimit || uploads.Count != form.Files.Count)
            return Problem(400, "请通过 files 上传 1 至 60 个文件");
        if (uploads.Any(file => file.Length > fileLimit) || uploads.Sum(file => file.Length) > packageLimit)
            return Problem(413, "文件超过 120 MB 或整包超过 400 MB");

        using var rules = JsonDocument.Parse(form.TryGetValue("rules", out var ruleText) ? ruleText.ToString() : "{}");
        if (rules.RootElement.ValueKind != JsonValueKind.Object)
            return Problem(400, "rules 必须是规则 JSON 对象");
        if (analyze && !rules.RootElement.TryGetProperty("options", out _))
            return Problem(400, "请提供 Sales-Buddy 规则快照");
        var mode = form.TryGetValue("mode", out var modeText) ? modeText.ToString() : "rules";
        if (mode is not ("rules" or "model" or "replay") || (!analyze && mode != "rules"))
            return Problem(400, "mode 必须是 rules、model 或 replay");
        var verdictText = form["verdicts"].ToString();
        if ((mode == "replay") != !string.IsNullOrWhiteSpace(verdictText))
            return Problem(400, "replay 模式需要提供 verdicts JSON");
        using var replay = mode == "replay" ? JsonDocument.Parse(verdictText) : null;
        if (replay is not null && replay.RootElement.ValueKind != JsonValueKind.Object)
            return Problem(400, "verdicts 必须是以条款键索引的 JSON 对象");
        if (mode == "model" && !model.Configured)
            return Problem(503, "服务未配置模型地址、密钥和模型名称");

        var inputs = new List<SourceFile>(uploads.Count);
        var paths = new HashSet<string>(StringComparer.Ordinal);
        foreach (var file in uploads)
        {
            var path = file.FileName.Replace('\\', '/');
            if (path.Length is 0 or > 1024 || path.Split('/').Any(part =>
                part is "" or "." or ".." || part.Contains(':') || part.Any(char.IsControl)))
                return Problem(400, "文件路径不合法");
            if (!paths.Add(path))
                return Problem(400, "上传文件的相对路径重复");
            using var buffer = new MemoryStream((int)file.Length);
            await file.CopyToAsync(buffer, token);
            inputs.Add(new(path, buffer.ToArray()));
        }

        var options = TenderJson.Get(rules.RootElement, "options");
        var extraction = Extractor.Extract(inputs, new ExtractionOptions(
            TenderJson.BoundedInt(options, "maxPagesPerFile", 600, 1, 2000),
            TenderJson.BoundedInt(options, "minCharsPerPage", 40, 1, 10000)), token);
        if (!analyze)
            return Results.Ok(extraction);

        var analysis = RuleEngine.Analyze(extraction, rules.RootElement, replay?.RootElement);
        var modelCalls = 0;
        if (mode == "model")
        {
            var candidates = JsonSerializer.SerializeToElement(analysis.Candidates, TenderJson.Web);
            var judged = await model.JudgeAsync(candidates, rules.RootElement, token);
            modelCalls = judged.Calls;
            analysis = RuleEngine.Analyze(extraction, rules.RootElement, judged.Replay);
        }
        return Results.Ok(new { extraction, analysis, mode, modelCalls });
    }
    catch (JsonException)
    {
        return Problem(400, "规则或判定 JSON 格式无效");
    }
    catch (InvalidDataException)
    {
        return Problem(400, "无法读取上传请求");
    }
    catch (FormatException exception)
    {
        return Problem(400, exception.Message);
    }
    catch (TenderModelException exception)
    {
        return Problem(502, exception.Message);
    }
}

static IResult Problem(int status, string detail) => Results.Problem(detail: detail, statusCode: status);
