using System.Diagnostics;
using System.Text.Json;
using System.Threading.Channels;

namespace TenderDotnet;

public sealed record StagedTenderFile(string Path, string DiskPath);
public sealed record TenderUploadProgress(string Stage, int Done, int Total, string Message);
public sealed record TenderUploadJob(string Id, string Status, string? BidId, string By, string PackageName,
    TenderUploadProgress Progress, DateTimeOffset CreatedAt, string? RunId = null, string? Error = null);

public sealed class TenderUploadJobs(IConfiguration configuration, ILogger<TenderUploadJobs> logger)
    : BackgroundService
{
    private const int QueueCapacity = 4;
    private const int RetainedJobs = 16;
    private const int MaxRulesBytes = 4 * 1024 * 1024;
    private static readonly TimeSpan Retention = TimeSpan.FromHours(24);
    private readonly Channel<PendingJob> queue = Channel.CreateBounded<PendingJob>(
        new BoundedChannelOptions(QueueCapacity) { SingleReader = true });
    private readonly object gate = new();
    private readonly Dictionary<string, JobState> jobs = new(StringComparer.Ordinal);

    private sealed record PendingJob(string Id, string Directory, IReadOnlyList<StagedTenderFile> Files);
    private sealed record JobState(TenderUploadJob Job, DateTimeOffset? FinishedAt = null, string? ResultPath = null);

    public bool TryEnqueue(string directory, IReadOnlyList<StagedTenderFile> files, string? bidId, string by,
        string packageName, out TenderUploadJob? job)
    {
        var pending = new PendingJob(Guid.NewGuid().ToString("N"), directory, files);
        var candidate = new TenderUploadJob(pending.Id, "running", bidId, by, packageName,
            new TenderUploadProgress("extract", 0, files.Count, "等待解析"), DateTimeOffset.UtcNow);

        lock (gate)
        {
            jobs.Add(pending.Id, new JobState(candidate));
            if (queue.Writer.TryWrite(pending))
            {
                job = candidate;
                return true;
            }
            jobs.Remove(pending.Id);
        }

        job = null;
        return false;
    }

    public TenderUploadJob? Get(string id)
    {
        lock (gate)
            return jobs.GetValueOrDefault(id)?.Job;
    }

    public Stream? OpenResult(string id)
    {
        lock (gate)
        {
            if (jobs.GetValueOrDefault(id)?.ResultPath is not { } path)
                return null;
            try
            {
                return new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete,
                    bufferSize: 65536, FileOptions.Asynchronous | FileOptions.SequentialScan);
            }
            catch (IOException)
            {
                return null;
            }
        }
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        string? resultDirectory = null;
        try
        {
            resultDirectory = Directory.CreateTempSubdirectory("tender-upload-results-").FullName;
            var cleanup = SweepExpiredAsync(stoppingToken);
            await foreach (var pending in queue.Reader.ReadAllAsync(stoppingToken))
                await ProcessAsync(pending, resultDirectory, stoppingToken);
            await cleanup;
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
        }
        finally
        {
            queue.Writer.TryComplete();
            while (queue.Reader.TryRead(out var abandoned))
                DeleteDirectory(abandoned.Directory);
            if (resultDirectory is not null)
                DeleteDirectory(resultDirectory);
        }
    }

    public override Task StopAsync(CancellationToken cancellationToken)
    {
        queue.Writer.TryComplete();
        return base.StopAsync(cancellationToken);
    }

    private async Task ProcessAsync(PendingJob pending, string resultDirectory, CancellationToken token)
    {
        var job = Get(pending.Id)!;
        var timer = Stopwatch.StartNew();
        var resultPath = Path.Combine(resultDirectory, job.Id + ".json");
        var keepResult = false;
        try
        {
            Update(new JobState(job with { Progress = job.Progress with { Message = "正在提取文件" } }));
            using var rules = await LoadRulesAsync(token);
            var options = rules is not null ? TenderJson.Get(rules.RootElement, "options") : default;
            var extraction = await Extractor.ExtractStagedAsync(pending.Files, new ExtractionOptions(
                TenderJson.BoundedInt(options, "maxPagesPerFile", 600, 1, 2000),
                TenderJson.BoundedInt(options, "minCharsPerPage", 40, 1, 10000)), done =>
            {
                Update(new JobState(job with
                {
                    Progress = job.Progress with { Done = done, Message = "正在提取文件" }
                }));
            }, token);

            AnalysisResult? analysis = null;
            if (rules is not null)
            {
                Update(new JobState(job with
                {
                    Progress = new TenderUploadProgress("judge", 0, 1, "正在匹配招标条款")
                }));
                token.ThrowIfCancellationRequested();
                analysis = RuleEngine.Analyze(extraction, rules.RootElement);
            }

            Update(new JobState(job with { Progress = new TenderUploadProgress("summary", 0, 1, "正在保存解析结果") }));
            await using (var output = new FileStream(resultPath, FileMode.CreateNew, FileAccess.Write, FileShare.None,
                bufferSize: 65536, useAsync: true))
            {
                await JsonSerializer.SerializeAsync(output, new
                {
                    job.Id, job.BidId, job.PackageName, Source = "upload", job.CreatedAt,
                    DurationMs = timer.ElapsedMilliseconds, extraction.Files, extraction.Skipped, Analysis = analysis
                }, TenderJson.Web, token);
            }
            keepResult = true;
            Update(new JobState(job with
            {
                Status = "done", RunId = job.Id, Progress = new TenderUploadProgress("summary", 1, 1, "解析完成")
            }, DateTimeOffset.UtcNow, resultPath));
        }
        catch (OperationCanceledException) when (token.IsCancellationRequested)
        {
            Fail(job, "服务停止，解析任务已取消");
        }
        catch (Exception exception) when (exception is not OutOfMemoryException)
        {
            logger.LogWarning("Tender upload job {JobId} failed ({FailureType})", job.Id, exception.GetType().Name);
            Fail(job, exception is RulesConfigurationException ? "服务端规则配置无法读取或格式无效" : "解析任务失败，请重新上传");
        }
        finally
        {
            if (!keepResult) DeleteResult(resultPath);
            DeleteDirectory(pending.Directory);
            SweepFinished();
        }
    }

    private sealed class RulesConfigurationException : Exception { }

    private async Task<JsonDocument?> LoadRulesAsync(CancellationToken token)
    {
        var path = configuration["TENDER_RULES_PATH"];
        if (string.IsNullOrWhiteSpace(path))
            return null;

        try
        {
            await using var input = File.OpenRead(path);
            if (input.Length > MaxRulesBytes)
                throw new RulesConfigurationException();
            var rules = await JsonDocument.ParseAsync(input, cancellationToken: token);
            if (TenderJson.Get(rules.RootElement, "options").ValueKind == JsonValueKind.Object)
                return rules;
            rules.Dispose();
            throw new RulesConfigurationException();
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or JsonException or ArgumentException)
        {
            throw new RulesConfigurationException();
        }
    }

    private void Update(JobState state)
    {
        lock (gate)
            jobs[state.Job.Id] = state;
    }

    private void Fail(TenderUploadJob job, string error)
    {
        var progress = Get(job.Id)?.Progress ?? job.Progress;
        Update(new JobState(job with { Status = "failed", Error = error, Progress = progress }, DateTimeOffset.UtcNow));
    }

    private async Task SweepExpiredAsync(CancellationToken token)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromHours(1));
        try
        {
            while (await timer.WaitForNextTickAsync(token))
                SweepFinished();
        }
        catch (OperationCanceledException) when (token.IsCancellationRequested)
        {
        }
    }

    private void SweepFinished()
    {
        var cutoff = DateTimeOffset.UtcNow - Retention;
        List<JobState> expired;
        lock (gate)
        {
            expired = jobs.Values.Where(state => state.FinishedAt.HasValue)
                .OrderByDescending(state => state.FinishedAt)
                .Where((state, index) => index >= RetainedJobs || state.FinishedAt < cutoff)
                .ToList();
            foreach (var state in expired)
                jobs.Remove(state.Job.Id);
        }

        foreach (var state in expired)
            if (state.ResultPath is not null)
                DeleteResult(state.ResultPath);
    }

    private void DeleteDirectory(string path)
    {
        try
        {
            Directory.Delete(path, recursive: true);
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            logger.LogWarning("Could not clean tender upload temporary directory ({FailureType})", exception.GetType().Name);
        }
    }

    private void DeleteResult(string path)
    {
        try
        {
            File.Delete(path);
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            logger.LogWarning("Could not clean tender upload result ({FailureType})", exception.GetType().Name);
        }
    }
}
