# 投标文件解析服务

独立的 ASP.NET Core 服务，目标框架是 `net8.0`。服务在进程内抽取文件、分段和归属条款，并根据请求提供的审查清单执行红线检查。HTTP 接口由服务本身提供。对照工具使用现有 Sales-Buddy TypeScript 解析器运行基线。

## 本地启动

在仓库根目录执行：

```sh
dotnet build services/tender-dotnet/TenderDotnet.csproj -c Release
dotnet run --project services/tender-dotnet/TenderDotnet.csproj --no-launch-profile
curl http://127.0.0.1:5088/health
```

默认绑定 `127.0.0.1:5088`。PDF 使用 PdfPig，Office 文件和 ZIP 由 .NET 进程读取。服务接受 PDF、DOCX、XLSX、XLSM、TXT、CSV、Markdown 和 ZIP，旧版 DOC 走粗提取。扫描 PDF 返回扫描状态，图片和 KMZ 返回不支持。上传路径用来追溯来源，压缩包在内存中读取，服务不写入 Sales-Buddy 数据库。

## HTTP 接口

`POST /v1/extract` 和 `POST /v1/parse` 使用 `multipart/form-data`，需要请求头 `X-Tender-Request: 1`。用多个 `files` 字段上传文件，保留包内相对路径作为 multipart 文件名。解析还需要 `rules` 字段，内容为 Sales-Buddy 规则快照 JSON。响应提供抽取页、候选条款、拆标结果、排除原因和红线证据。

`/v1/parse` 支持三种模式。

- `rules`（默认）在本机用规则拆标。
- `replay` 读取 `verdicts`，格式为条款键到判定的 JSON 对象，也接受 `{"source":"model","verdicts":{...}}`。服务按当前原文验证判定。用于双方使用相同判定结果时的对照。
- `model` 使用服务环境变量 `MODEL_API_BASE_URL`、`MODEL_API_KEY` 和 `MODEL_NAME` 访问 OpenAI 兼容的 Chat Completions 接口。请求需要显式选择此模式才会发送条款。模型故障或判定未能与原文核对会返回错误。

例如，上传一份文件并使用本地规则：

```sh
curl -sS http://127.0.0.1:5088/v1/parse \
  -H 'X-Tender-Request: 1' \
  --form 'files=@/path/to/specification.pdf;filename=Appendices/specification.pdf' \
  --form 'rules=</path/to/rules.json' \
  --form 'mode=rules'
```

## 复现 Bungaban 对照

先用仓库的 Node 依赖运行 TypeScript 基线，再启动 .NET 服务用同一套规则和文件重跑。可在基线命令末尾附加其他规则快照路径，默认采用当前分支的出厂规则。

```sh
sample='/path/to/Bungaban'
out="$(mktemp -d)"
node --import tsx services/tender-dotnet/compare-sample.mjs reference "$sample" "$out"
node --import tsx services/tender-dotnet/compare-sample.mjs compare "$sample" "$out"
```

`differences.json` 按相对路径、页码和去空白后规范化的原文匹配拆标项，同时报告命中项的条款键、归属、强度和风险差异。该口径可定位换行、列表或表格变化引起的差异。报告和抽取明细包含标书原文，应留在本地。

HTTP 冒烟测试启动临时 .NET 服务和本机模型桩，验证独立抽取、规则拆标、逐项风险和数值证据、普通条款回放以及结构化表格归属：

```sh
node services/tender-dotnet/smoke-test.mjs
```

## 销售投标上传（018）

`POST /api/bids/{bidId}/tender/upload` 接受浏览器的 multipart 请求。可选 `name` 是包名，重复的 `files` 字段携带文件，`filename` 填 UTF-8 相对路径。接口保留目录，拒绝绝对路径和上级目录引用。

```sh
curl -sS http://127.0.0.1:5088/api/bids/BID-demo/tender/upload \
  --form 'name=招标包' \
  --form 'files=@./specification.docx;filename=招标包/附录 B/技术 要求.docx'
```

响应中的 `id` 用于 `GET /api/tender/jobs/{id}`。任务完成后，用 `runId` 请求 `GET /api/tender/runs/{id}`，其中的 `files[].path` 是完整相对路径，`files[].name` 是显示名。给服务配置 `TENDER_RULES_PATH` 后，后台会在抽取后按该规则快照生成拆标分析。该入口运行在独立服务里，任务和结果短期留存在本机，Sales-Buddy 仍有独立的投标数据服务。

上传上限是 60 个文件、单文件 120 MiB、整包文件数据 400 MiB。上传路由允许 404 MiB 请求体，预留 multipart 开销。ZIP 仍按解析器限制展开，系统文件、Office 临时文件和空文件不纳入结果。

### 前置代理

- Nginx 可在独立服务的 `server` 中引入 [nginx-upload.conf](hosting/nginx-upload.conf)。该片段只调高上传路由的请求体限制，并把 Nginx 自己返回的 413 转为中文 JSON。轮询和读取结果的请求也应由该站点代理到同一个 .NET 服务。
- IIS 可将 [iis-upload.config](hosting/iis-upload.config) 的 `location` 合入独立服务的 `web.config)。IIS 请求过滤器会先检查请求体，超过过滤器上限时可能先返回 IIS 的 404.13。需要前端同样读取中文 `message` 时，在部署环境为 404.13 配置 JSON 响应。应用程序内的 400 / 413 已统一返回中文 JSON。
- 片段用于配置 .NET 站点。部署后用实际上传路径复测，确认前置代理和更上游的网关限制均容纳这一上限。

### HTTP 回归

```sh
dotnet build services/tender-dotnet/TenderDotnet.csproj -c Release
node --test services/tender-dotnet/upload-smoke-test.mjs
```
