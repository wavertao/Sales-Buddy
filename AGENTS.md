# Repository workflow

- `main` is the stable baseline. `develop` is the integration branch.
- After the initial repository import, start every implementation on a new `codex/<short-task>` branch based on the latest `develop`. Human-authored branches may use `feature/`, `fix/`, or `docs/`.
- Do not implement or commit routine changes directly on `main` or `develop`. Push the task branch and open a pull request targeting `develop`. Promote verified releases with a separate PR from `develop` to `main`.
- Fetch before branching when network access is available. Preserve unrelated local changes. Do not force-push shared branches, rewrite remote history, or reset user data.
- A request to implement a change authorizes its task branch, commits, push and reviewable PR. Merge only when the user's request includes merging or releasing.
- Use `npm run test:ci` and `npm run build` for portable checks. Run `npm test` and relevant Playwright journeys locally when the change affects CRM, conversations, memory, or P11. Full presentation generation tests require the separately configured Artifact runtime; never claim that the portable suite covers those operations.
- Never commit `.env`, API keys, runtime databases, local conversations/memory, uploads, or generated private reports. Run `npm run security:check` against staged changes before committing. Use `.env.example` for blank configuration.
- Keep product planning under `docs/`, Pencil sources under `designs/`, sales knowledge under `knowledge/sales/`, research under `knowledge/research/`, and bundled PPT assets under `assets/presentations/`. All databases, memory, uploads, reports and test runs belong under ignored `runtime/`. Use the shared paths and test-directory helper; never create root-level `data-test-*` folders. Update relevant documentation and describe validation in the PR.
- Do not run scenario reset or overwrite existing user-created CRM records as part of ordinary development or deployment.

Initial import exception: the first baseline commit may initialize an empty `main`, followed by creation of `develop` at the same revision.

## UI 还原：必须照原型一比一实现（强制，用户多次明确要求）

用户的要求是 **一比一还原 Pencil 原型**，不是"看起来差不多"。以下规则每次都适用，不得凭截图目测：

1. **以 `.pen` 文件为唯一事实来源**。原型路径：`原型/CRM智能助手 V ft1026 v2.pen`（工作区根目录下 `原型/`，不是仓库内 `designs/`）。改任何页面前，必须先按屏名找到对应屏节点，读它和子节点的属性。
2. **读的是节点真实属性，不是观感**。每个元素都要核对 `width` / `height` / `padding` / `gap` / `cornerRadius` / `fill` / `stroke` / `fontSize` / `fontWeight` / `textAlign` / `layoutPosition` / `x` / `y`。禁止"看着像""大概 14px"这类估数值的写法。
3. **图层关系和定位同样要还原**：绝对定位 vs 流式布局、层级顺序、常驻层与浮层的叠加关系（例如输入栏常驻 + 长文本框浮在上方），以及圆角写法（如 `[0,24,24,0]`）。
4. **状态要按原型拆全**：一屏往往只是某个状态（录音中 / 长文本 / 润色中 / 润色完成 / 空态 / 展开态）。实现时覆盖原型列出的每种状态，不要只做默认态。
5. **不要用组件库默认样式凑**。全局 `label`、`input`、`button` 的默认样式会污染布局（已知踩坑：`label{flex-direction:column}` 把搜索框压扁、input 默认边框造成"框里套小框"、按钮行高撑出空白行）。视觉容器用 `div`/`article`，交互元素才用 `button`，必要时显式重置。
6. **改完必须实测比对**：用 Playwright 截图 + `getComputedStyle` 量出实际值，和 pen 节点值逐项对照后再交付；尺寸不一致就继续改，不要交"近似版"。
7. **同构组件先抽公共件再复用**（如搜索框 `SbSearch`），页面只覆盖尺寸，不重复写外观。
8. 无法一比一（缺数据、缺模型、缺资源）时，**明确说明差在哪、为什么**，不要静默降级成近似实现。

### 快速取节点的方法

```bash
# 列出某屏的节点树（替换 NODE_ID 为屏 id，如 DMlUJ = C01.30 新对话）
node /tmp/dump-pen.js NODE_ID

# 按屏名找 id
node -e "const d=require('./原型/CRM智能助手 V ft1026 v2.pen');..." # 或 <workspace>/tools 下的提取脚本
```

屏 id 参考：`DMlUJ` C01.30 新对话（移动）、`Y0reEL` C17.14 PC 聊天记录、`TE9DJ` C13.4 侧边栏展开、`Q1GLw` C13.1 移动首页、`PUeqA` C17.1a PC 待办、`h9gkKB` C17.1b PC 日程、`G8KKQx` C13.3 语音输入中、`p9veLz` C13.8 长文本输入、`GVr1X` C13.9 润色中、`VjGhs` C13.10 润色完成。

## Pushing from this machine (Windows + proxy + DSH sandbox)

- Direct access to github.com is reset (`Recv failure: Connection was reset`). The machine uses a system proxy at `127.0.0.1:7897` (Clash-style), but **git does not read the Windows system proxy** — set it explicitly:
  ```powershell
  $env:HTTP_PROXY="http://127.0.0.1:7897"; $env:HTTPS_PROXY="http://127.0.0.1:7897"
  ```
- Inside the restricted DSH sandbox git cannot reach Windows credentials (`schannel: AcquireCredentialsHandle failed: SEC_E_NO_CREDENTIALS`). Run `push` / `fetch` / `ls-remote` **outside the sandbox** (`danger-full-access`); credentials come from Git Credential Manager, no re-login needed.
- Self-check: `git -C . ls-remote --heads origin`. After pushing: `git fetch origin`, `git status -sb` shows no `ahead`, and `git log --oneline origin/<branch>..HEAD` is empty.
- Remote: `https://github.com/wavertao/Sales-Buddy.git`. Details and the same commands also live in the workspace-level `D:\AICRM\AGENTS.md`.

## Pushing from this machine (macOS + gh + DSH sandbox)

- Authenticate with the GitHub CLI instead of a username/password prompt: install `gh`, then run `gh auth login --hostname github.com --git-protocol https --web` and enter the one-time code at https://github.com/login/device. The token is kept in the macOS keychain (`gh auth status` shows the active account and scopes).
- The restricted DSH sandbox (`workspace-write`) cannot read the keychain or `~/.config/gh`, so `git push` fails with `could not read Username for 'https://github.com'`. Run `push`, `fetch`, `ls-remote` and `gh pr` commands with `danger-full-access`.
- Self-check: `git ls-remote --heads origin`; after pushing run `git fetch origin` and confirm `git status -sb` shows no `ahead`.
- Remote: `https://github.com/wavertao/Sales-Buddy.git`.
