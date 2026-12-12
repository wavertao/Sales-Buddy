using Microsoft.AspNetCore.Http.Features;
using Microsoft.Net.Http.Headers;

namespace TenderDotnet;

internal static class TenderUploads
{
    private const long FileLimit = 120L * 1024 * 1024;
    private const long PackageLimit = 400L * 1024 * 1024;
    private const long RequestLimit = PackageLimit + 4 * 1024 * 1024;
    private const int FileCountLimit = 60;
    private static readonly FormOptions UploadFormOptions = new()
    {
        MultipartBodyLengthLimit = RequestLimit,
        ValueCountLimit = FileCountLimit + 4,
        ValueLengthLimit = 4096
    };

    public static void MapRoutes(WebApplication app)
    {
        app.MapPost("/api/bids/{bidId}/tender/upload",
            (string bidId, HttpRequest request, TenderUploadJobs jobs, CancellationToken token) =>
                Upload(bidId, request, jobs, app.Logger, token));
        app.MapGet("/api/tender/jobs/{id}", (string id, TenderUploadJobs jobs) =>
            jobs.Get(id) is { } job ? Results.Ok(job) : Error(404, "解析任务不存在"));
        app.MapGet("/api/tender/runs/{id}", (string id, HttpResponse response, TenderUploadJobs jobs) =>
        {
            response.Headers.CacheControl = "no-store";
            return jobs.OpenResult(id) is { } stream
                ? Results.File(stream, "application/json") : Error(404, "解析结果不存在");
        });
    }

    private static async Task<IResult> Upload(string bidId, HttpRequest request, TenderUploadJobs jobs,
        ILogger logger, CancellationToken token)
    {
        if (string.Equals(request.Headers["Sec-Fetch-Site"], "cross-site", StringComparison.OrdinalIgnoreCase))
            return Error(403, "不允许跨站上传");
        if (!MediaTypeHeaderValue.TryParse(request.ContentType, out var mediaType)
            || !mediaType.MediaType.Equals("multipart/form-data", StringComparison.OrdinalIgnoreCase))
            return Error(400, "请使用 multipart/form-data 上传文件");
        if (string.IsNullOrWhiteSpace(bidId) || bidId.Length > 400 || bidId.Any(char.IsControl))
            return Error(400, "投标编号无效");

        var sizeFeature = request.HttpContext.Features.Get<IHttpMaxRequestBodySizeFeature>();
        if (sizeFeature is { IsReadOnly: false })
            sizeFeature.MaxRequestBodySize = RequestLimit;
        if (request.ContentLength > RequestLimit)
            return UploadTooLarge();

        request.HttpContext.Features.Set<IFormFeature>(new FormFeature(request, UploadFormOptions));
        IFormCollection form;
        try
        {
            form = await request.ReadFormAsync(token);
        }
        catch (BadHttpRequestException exception)
        {
            return exception.StatusCode == StatusCodes.Status413PayloadTooLarge
                ? UploadTooLarge() : Error(400, "无法读取上传请求");
        }
        catch (InvalidDataException)
        {
            return Error(400, "无法读取上传请求，请检查 multipart 格式并确保最多上传 60 个文件");
        }
        catch (IOException) when (!token.IsCancellationRequested)
        {
            return Error(400, "上传请求未能完整读取");
        }

        var uploads = form.Files.GetFiles("files");
        if (uploads.Count is 0 or > FileCountLimit || uploads.Count != form.Files.Count)
            return Error(400, "请通过 files 上传 1 至 60 个文件");
        if (uploads.Any(file => file.Length > FileLimit) || uploads.Sum(file => file.Length) > PackageLimit)
            return UploadTooLarge();

        var accepted = new List<(string Path, IFormFile File)>();
        var paths = new HashSet<string>(StringComparer.Ordinal);
        foreach (var file in uploads)
        {
            var path = file.FileName.Replace('\\', '/');
            var parts = path.Split('/');
            if (path.Length is 0 or > 1024 || parts.Any(part =>
                part is "" or "." or ".." || part.Contains(':') || part.Any(char.IsControl)))
                return Error(400, "文件路径不合法，请使用安全的相对路径");
            if (file.Length == 0 || Extractor.IsMetadataPath(path))
                continue;
            if (!paths.Add(path))
                return Error(400, "上传文件的相对路径重复");

            accepted.Add((path, file));
        }

        if (accepted.Count == 0)
            return Error(400, "没有可解析的文件，请检查文件夹内容");

        var names = form["name"];
        var name = names.ToString().Trim();
        if (names.Count > 1 || name.Length > 1024 || name.Any(char.IsControl))
            return Error(400, "包名无效");
        if (name.Length == 0)
            name = accepted[0].Path.Split('/')[0];

        string? stagingDirectory = null;
        try
        {
            stagingDirectory = Directory.CreateTempSubdirectory("tender-upload-").FullName;
            var staged = new List<StagedTenderFile>(accepted.Count);
            foreach (var (path, file) in accepted)
            {
                var stagedPath = Path.Combine(stagingDirectory, Guid.NewGuid().ToString("N"));
                await using (var stream = new FileStream(stagedPath, FileMode.CreateNew, FileAccess.Write,
                    FileShare.None, 64 * 1024, FileOptions.Asynchronous | FileOptions.SequentialScan))
                {
                    await file.CopyToAsync(stream, token);
                }

                staged.Add(new StagedTenderFile(path, stagedPath));
            }

            token.ThrowIfCancellationRequested();
            var by = request.HttpContext.User.Identity?.Name ?? "系统";
            if (!jobs.TryEnqueue(stagingDirectory, staged, bidId, by, name, out var job))
                return Error(503, "解析任务繁忙，请稍后重试");

            stagingDirectory = null;
            return Results.Ok(job);
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            logger.LogWarning(exception, "Unable to stage tender upload");
            return Error(503, "暂时无法保存上传文件，请稍后重试");
        }
        finally
        {
            if (stagingDirectory is not null)
            {
                try
                {
                    Directory.Delete(stagingDirectory, recursive: true);
                }
                catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
                {
                    logger.LogWarning(exception, "Unable to clean up a staged tender upload");
                }
            }
        }
    }

    private static IResult UploadTooLarge() => Error(413, "单个文件不能超过 120 MB，整包不能超过 400 MB");

    private static IResult Error(int status, string message) => Results.Json(new { message }, statusCode: status);
}
