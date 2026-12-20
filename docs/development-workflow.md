# 开发流程与合并门禁

> 硬规则。CI 失败先读本文件，再动代码。分支模型与前端约束见 [AGENTS.md](../AGENTS.md)。

## 0. 红线

- 所有改动走 PR，禁止直接 push dev / main / release。
- 每个 PR 必须关联 issue；没有 issue 不允许合并。
- 每个 PR 必须经过独立 review（由非 PR 作者提交），并在 PR 上留下晚于最新 commit 的 review 评论；有潜在问题禁止合并。
- 不确定先 ask：需求、边界、选型、数据、安全等任何不确定问题，都必须先问用户/负责人，不得自行假设。
- 一个 PR 只做一类修改；规模过大直接打回拆分。
- CI 红或发现 bug：先建 issue，再修复，PR 关联该 issue。
- review 锁：独立评审必须由非 PR 作者提交；只能经 PR 合并 + required checks + 对话解决 + review 结论；不强制其他 owner approve，作者可在 review 无阻断后自行合并。
- 不允许绕过 review 流程、CI/ruleset、删除或弱化门禁。

## 1. Issue first

- bug、CI 红、线上问题、功能、重构、安全/性能、流程改动都必须有 issue。
- 每个 PR 对应一个 issue；同一类拆分可共用，不同类必须另建。

    gh issue create --title "fix: 描述问题" --body "现象 / 期望 / 验收标准"

- PR 描述用 Closes #123 / Fixes #123 / Refs #123 关联；建议独立成行，代码块、缩进代码、行内代码与 HTML 注释里的关键字不算。
- pr-guard 只做文本关联（只认 Closes / Fixes / Resolves / Refs 前缀，裸 `issue #123` 不算），不校验 issue 是否存在/OPEN；review 必须人工核对，不一致同样阻断。

## 2. 分支、PR 与规模

- 远程仓库只保留 `dev`（开发）/ `main`（部署）/ `release`（发行）三条长期分支，不保留任何临时分支。
- 从 dev 切：feat/*、fix/*、refactor/*、docs/*、chore/*；紧急修复从 release 切 hotfix/*。
- 临时分支只存在于个人 fork，不得推送到上游仓库；上游出现临时分支即违规，须立即删除。
- PR 标题必须是单一 Conventional Commit 类型（scope 允许字母/数字/点/连字符，可用 !）。
- 一个 PR 只允许一类修改：功能、重构、格式化、文档不能混在一起；review 必须确认。
- pr-guard 只限**改动文件数**：**手写部分** ≤20 个文件；超过直接打回，按“一类一 PR”拆分。
- **改动文件清单按完整分页核对**：CI 用 `gh api --paginate "repos/${GITHUB_REPOSITORY}/pulls/${PR_NUMBER}/files?per_page=100" --jq '.[].filename | @json'` 拉全量文件名（每行一个 JSON 字符串，文件名里的换行、竖线、首尾空格等由 JSON 转义，避免被逐行或按竖线切分误读）；`gh pr view --json files` 只返回第一页（最多 100 个），不能当完整清单。CI 在抓取清单前后各读取一次 PR 快照（`head.sha` / `changed_files`），要求两次一致且等于事件 payload 的 `pull_request.head.sha` / `changed_files`；`pr-guard` 在任何豁免之前核对清单条数与 `changed_files` 且拒绝重复路径：快照缺失/无效、版本漂移、清单格式非法、读取失败、请求失败、截断、重复路径或数量不一致一律直接失败，不按部分结果放行，也不退回 `changed_files` 估算。纯文档豁免与生成目录/字体分片规则只在清单完整核对通过后生效。
- **pr-guard 不限行数**。行数曾是「可 review 性」的代理，但在本仓库被生成物证明不可靠——一次契约改动会连带重生成上百行机器产物，按总量卡只会逼人砍测试。**单个文件多大由 `file-size` 管**（>500 行警告，>800 行失败），那才是「读不动」的直接判据。
- **生成物与第三方字体分片不计入文件数**：`backend/internal/api/`（oapi-codegen）、`backend/internal/store/`（sqlc）、`web/src/api/gen/`（orval）三个目录下的文件不参与统计；`web/public/archive/fonts/` 下仅 `.woff2` 第三方字体分片（路径不含 `..`）也不计入，同目录的许可、说明、样式或其它扩展名仍计入手写预算。生成物不靠人眼 review，而是由 `contract` job「重新生成后 `git diff --exit-code`」校验，那道门禁比任何行数规则都可靠。往这份白名单加路径 = 声明该目录不再手写，需在 PR 说明里讲清；要放的是手写文件，正确做法是把它挪出去。当前 default（classic）的源码在 `web/`；其余前端源码由 `frontends.json.sources` 决定（目标态），每套前端有各自的生成目录，分别按同一规则校验。
- **纯文档 PR 豁免文件数上限**：完整改动清单核对通过后，改动全部位于 `docs/` 下时 `pr-guard` 只校验标题类型与 issue 关联，不校验文件数（`pr-guard` 本身不限行数，也不存在 500 行的 PR 上限；单文件大小由 `file-size` 管，`.md` 不在其源码扩展名扫描范围内）。混入任何非 `docs/` 文件即恢复文件数校验（fail-closed）；纯文档 PR 仍须独立评审并满足其他 CI 门禁。
- PR 描述至少包含：关联 issue、变更类型/范围、为什么、验证、风险、影响面、review 结果。

## 3. 本地检查

    pnpm --dir web format:check
    pnpm --dir web lint
    pnpm --dir web typecheck
    pnpm --dir web test
    pnpm --dir web check:ui
    pnpm --dir web build
    node scripts/check-file-size.mjs
    node --test scripts/*.test.mjs
    pnpm --dir web test:e2e      # 浏览器用例（冒烟 + 七步闭环），要求 API + 前端已经起着，见 开发环境.md
    cd backend && go vet ./... && go test ./...

当前 default（classic）在 `web/`；其余前端由 `frontends.json.sources` 决定，每套分别跑同一组 format / lint / typecheck / test / build / check:ui 命令。

仓库工具（`scripts/` 下的门禁脚本）在**根目录**用 npm 装依赖，只有 `contract` 相关的那几个需要：

    npm ci                       # 首次或 package-lock.json 变了之后
    node scripts/check-contracts.mjs
    node scripts/check-schema.mjs
    node scripts/check-constants.mjs
    node scripts/check-migrations.mjs
    node scripts/check-api-compat.mjs  # 契约兼容，见 api/COMPATIBILITY.md
    node scripts/check-layering.mjs    # 后端分层，见 后端分层约定.md
    node scripts/check-single-source.mjs   # 同一件事不许写第二遍，见下
    node scripts/check-negative-cases.mjs  # 每个端点至少一条反例，见下
    node scripts/check-api-doc.mjs         # 契约描述中的端点数与基线一致
    node scripts/check-docs-refs.mjs       # 文档点名的仓库文件必须存在
    node scripts/check-loose-points.mjs    # 松点台账编号/落点/日期行结构
    node scripts/verify-schema.mjs   # 真库校验，见下

**为什么根目录是 npm、`web/` 是 pnpm**：根目录只有一件事要做——把 `db/schema/*.sql` 灌进一个
PostgreSQL 18 跑断言。唯一依赖是 `@electric-sql/pglite`（WASM 版 PG，零传递依赖），脚本本身是
裸 `node`（无构建、无打包）。给它引一套 pnpm workspace 只会让「跑个门禁」多两步。两套包管理
互不 import、互不影响：`web/` 的 `pnpm-lock.yaml` 和根目录的 `package-lock.json` 各自独立。

本地怎么把库、API、前端跑起来，以及两个本机常见的踩坑（pnpm EPERM / vite 端口被排除），见 [`开发环境.md`](开发环境.md)。

### 单文件行数

`file-size` 扫描 git 跟踪的源码（`.go` `.ts` `.tsx` `.js` `.jsx` `.mjs` `.cjs` `.css`），排除 `.d.ts` 与三个生成目录（`backend/internal/api/`、`backend/internal/store/`、`web/src/api/gen/`，名单与 `check-pr.mjs` 共用）。`backend/internal/httpapi/previewassets/model-viewer.min.js` 是随仓库逐字分发的第三方文件，不按行数统计，改为校验内容 sha256（`VENDORED` 登记；内容被改会红）。**`pr-guard` 不设改动行数上限**，单文件行数只由这道门禁管；`web/public/archive/fonts/` 下的 `.woff2` 字体分片不在源码扩展名内，也不计入 `pr-guard` 文件数。门禁脚本用 `node --test scripts/*.test.mjs` 自检。当前 default（classic）在 `web/`；其余前端由 `frontends.json.sources` 决定；每套前端分别跑同一组前端门禁，file-size 对每套源码一视同仁：

- 单文件 >500 行：过耦合风险警告（不红），review 必须关注，能拆则拆。
- 单文件 >800 行：直接失败，必须拆分。
- 按物理行统计；不要用压缩/生成代码绕过。

### 文档引用门禁（`check-docs-refs.mjs`）

文档里用反引号点名的仓库文件（`backend/…` / `web/…` / `db/…` / `api/…` / `scripts/…` /
`deploy/…` / `.github/…` 开头的路径）必须存在。拦的是这类形状：文件改名或拆开之后，文档还写着旧名字——
`detailOf` 从 `handlers.go` 搬到 `demos_read.go`、`api.gen.go` 早拆成两份。

**它能证明什么**：文档点到的路径真实存在。
**它不能证明什么**：文档对那段代码的描述是否正确。文本门禁到不了语义（松点 46）。

端点为什么不在它的管辖内：设计文档里大量引用**还没实现**的端点，那是正当的前瞻；
硬查会产出上百条误报，把门禁变成噪音。端点侧交给 `check-api-doc`（描述里的端点数
与契约一致）和 `check-negative-cases`（每个端点都要有反例）两道。

### 部署配置门禁（`check-deploy.mjs`）

宿主 `deploy/nginx/deepdemos.conf` 里五段反代（`/api/`、`/healthz`、`/preview/`、`/download/`、
`/_frontend/`）、判定表 SPA 回退（`$uri $uri/ $spa_document_fallback` + `@spa_document_<id>`）、
上传上限（不小于契约允许的 200 MiB）都在；宿主配置与 `deploy/docker/nginx.conf.template` 还逐块检查
文档 `no-cache + Vary: Cookie`、资源 `immutable` 不带 `always`、带 `add_header` 的 location 必须
include 安全头。`deploy/nginx/security-headers.conf` 里有 CSP / nosniff / Referrer-Policy，
`deploy/systemd/deepdemos-api.service` 有 `EnvironmentFile=` 与 `ExecStart=`，
`docs/部署.md` §2.1 的 Go 构建入口和安装产物与 §4 的数据库命令及 `ExecStart=` 一致。
`check-docker-deploy.mjs` 另外要求镜像把每个启用变种的 dist 装到 `/usr/share/nginx/html/<id>/`。

**它能证明什么**：这些块没有被整段删掉或改歪；容器模板在 nginx 1.27 上过了 `nginx -t` 与 `docs/部署.md` §7 的
curl 断言（2026-12-09）。
**它不能证明什么**：二进制能否在目标机安装运行、主机名对不对、上传真的能过、单元真的能起——宿主 nginx
没加载过 `deploy/nginx/deepdemos.conf`（证书与 1.24 的 `http2` 差异只能在宿主机验），
`deploy/systemd/deepdemos-api.service` 也没被 `systemctl start` 起过。这些只在部署机按 `docs/部署.md` §7 的清单验。
安全头不再是唯一被真跑过的一份：2026-12-09 起容器模板本身也过了 `nginx -t` 与缓存/回退断言；
但宿主主配置仍未加载。`security-headers.conf` 在 2026-11-10 的容器实测里确实发出了头
（`docs/部署.md` §10.4）——那证明的是片段能用，不是宿主主配置能用。

### 作品形态文档门禁（`check-shape-docs.mjs`）

「能投什么」这件事有三份描述：`backend/internal/domain/demo/shapes.go` 里的格式词汇、
`db/migrations/*.sql` 里 `demo_type_formats` 的登记、`docs/作品形态接入清单.md` 给作者看的表格。
门禁比对这三方：代码认识的格式文档必须写到；数据库里每一对（类型, 格式）必须出现在
对应行；文档不许写代码不认识的格式。

**它能证明什么**：三份东西的集合一致——加了一种格式却忘了写文档，或者文档写了平台不
收的格式，都会红。
**它不能证明什么**：文档里的散文对不对（入口怎么放、目录结构、导出步骤都靠人看），
也不能证明某份真实作品真的能打开（那是形态矩阵 e2e 与预览用例的事）。

作者文档本身在 `docs/作者指南-网页与压缩包.md` 与 `docs/作者指南-三维模型与图片.md`，
它们指向接入清单，不再各写一份格式表。

### 单一出处门禁（`check-single-source.mjs`）

同一个判断只允许有一个出处。它拦的是这类形状：`hidden` 渠道的可见性判定同时写在
SQL（`backend/db/queries/demos.sql`）、Go（`backend/internal/httpapi/publish.go` / `download.go` / `demos_read.go` / `preview.go`）
和前端的 `DemoDetailPage.tsx` 里——任何一处改了口径，另外几处就悄悄不一致。

规则表在脚本顶部（可见性 SQL / 可见性 Go / 可见性前端 / 状态写入 / 审计写入）。存量记在
`scripts/single-source.baseline.json`，门禁只防「变多」：

- 新文件出现副本 → `emerged`，红；
- 同一文件副本变多 → `growth`，红；
- 清理后没同步收紧基线 → `stale`，红；
- `--update` **拒绝把基线变大**（只有基线不存在时才允许首次立账）。

存量清零不要求一次做完，但每笔改动顺手收一点。

> 它**能证明**：没有出现新的第二份判定。
> 它**不能证明**：现有 16 处副本之间逻辑真的等价——那需要把它们合并到一个函数里，是另一件事。

### 反例矩阵（`check-negative-cases.mjs`）

每个端点至少一条「它必须拒绝什么」，登记在 `api/negative-cases.json`：

```json
"GET /api/v1/demos/{slug}": [
  { "case": "渠道为 hidden 的作品对匿名访问者 404", "test": { "file": "backend/internal/httpapi/handlers_test.go", "name": "TestGetDemoHiddenChannelIs404" } }
]
```

门禁校验三件事：契约里每个端点都有反例、契约外的对外处理器（`/preview`、`/download`）也有、
每条反例指向的测试**真的存在**（Go 认 `func Name(`，前端认 `test('名字'`）。
加了端点不写反例 = 红——`POST /api/v1/demos` 的未登录 401 就是因为这道门禁才补上的。

> 它**能证明**：有一条测试叫这个名字。
> 它**不能证明**：那条测试断言得对。断言质量只能靠反向验证（把实现改坏一次，看它是否真红）。

契约基线 `api/surface.json` 也是这道门禁的依赖：`check-api-compat.mjs` 现在把「契约里有、
基线里没有」判成 `stale` 并失败（以前是 `ok`，于是基线可以悄悄落后于契约——实测落后过两个端点）。

## 3.1 提交信息

- 提交信息不得包含 AI 署名 trailer：禁止 `Co-authored-by: Copilot <…>`、`Co-authored-by: DeepSeek <…>` 等任何 AI 工具署名。
- 提交作者只写真实参与的人；AI 辅助不进入 commit 元数据。
- review 时发现 AI trailer 视为需要修正的问题（不阻断合并，但要求作者在后续提交中改正，不追溯改写已合入历史）。

## 4. Review（强制）

- dev / main / release 保留 PR 锁：只能经 PR 合并，required checks + 对话解决必须通过；不强制其他 owner approve。
- 所有 review 结论必须用 gh pr review 提交到 PR（--comment / --request-changes；本地查看分支可用 SSH git fetch），普通 issue comment 不算，不能只在聊天里说“看过了”；作者可在无阻断项后自行合并。
- 独立评审必须由非 PR 作者（GitHub 登录名与 PR 作者不同，大小写不敏感）提交；作者自己的 COMMENTED / APPROVED 不能充当独立评审。不强制 APPROVE 门槛；非 PR 作者提交未撤销的 CHANGES_REQUESTED（请求修改）阻断评审时 pr-guard 直接失败（分支规则同样阻止合并）。只有同一非作者评审人时间严格更晚、带完整且校验通过的结论落地段落的 APPROVED 能解除本人较早的 CHANGES_REQUESTED；其他人的阻断不受影响，之后再次要求修改仍阻断，普通短评、空批准、无效结论、已撤销、作者自评或过期的批准都不能解除。
- review 评论必须晚于最新 commit；push 后旧 review 失效，必须重新 review。已撤销（DISMISSED）、待提交（PENDING）或身份无法确认（缺少 user.login）的 review 不能充当独立评审；后到的撤销不会被较早的有效评审掩盖，缺失原因按最新一条非作者评审状态提示（历史 DISMISSED 不覆盖更晚的过期/待提交状态）。review 提交后重跑 pr-guard（gh run rerun <run-id> --failed）或等下一次 CI，避免旧红色结果留在 required check 上。
- CI 的 pr-guard 会分页读取全部 review，要求 PR 上至少有一条非 PR 作者、晚于最新 commit、body ≥10 字符的有效 review，并校验有效独立 review 的结论落地；后续没有结论落地段落的普通非作者短评（COMMENTED / APPROVED）不会覆盖较早带结论落地的有效评审，但新的 CHANGES_REQUESTED 阻断评审、后到的撤销、过期、结论格式错误、只有作者自评或缺身份记录都会直接红（包括跨页记录；同评审人更晚有效批准解除本人较早请求修改的边界见上条）。作者随后提交的评论不会覆盖独立评审的结论。
- review 中遇到不确定的问题，必须要求作者先 ask 用户/负责人并记录结论；未经确认的假设视为潜在问题，禁止合并。

### review 结论落地（`check-review.mjs` 会校验）

**每条发现都必须变成三种东西之一，「已修」不算收口。**

改完就没了的东西不可验证：没人能证明它不会再犯。2026-11-04 四轮 review 约 50 条发现全部「已修」却一条没变成门禁，于是下一轮又从零开始——所以这条写进门禁，而不是写在习惯里。

review 正文里必须有一段 `## 结论落地`：

```
## 结论落地
共 4 条。
- F1 详情没判渠道 → test: TestGetDemoHiddenChannelIs404
- F2 可见性判定写了十二遍 → gate: scripts/check-single-source.mjs
- F3 历史版本下载 → loose: 30
- F4 单文件扩展名可伪造 → wontfix: 走魔数嗅探，伪造扩展名改不了解析结果
```

四种收口方式：

| 写法 | 含义 | 门禁怎么验 |
| --- | --- | --- |
| `test: <名字>` | 变成一条测试 | 后端函数名 / 前端用例名必须真的存在 |
| `gate: <路径>` | 变成一道门禁 | 脚本文件必须存在 |
| `loose: <编号>` | 认了不做，记进 [`已知松点.md`](已知松点.md) | 那一条必须真的在文档里 |
| `wontfix: <理由>` | 决定不改 | 理由 ≥10 字，否则下一轮会被重新提出 |

「共 N 条」不是形式：它是唯一能验的完整性约束——声明几条就必须落地几条，少一条就红。


### 盲审（agent 可派发子 agent）

1. 派发一个不继承作者上下文的子 agent，只给仓库、PR 编号、AGENTS.md 和本文件。
2. 审阅者执行（改动文件必须按完整分页拉取；`gh pr view --json files` 只返回第一页、最多 100 个，不能作为完整改动清单）：

       gh pr view <PR> --json title,body,additions,deletions,changedFiles
       gh api --paginate "repos/{owner}/{repo}/pulls/<PR>/files?per_page=100" --jq '.[].filename | @json'
       gh pr diff <PR>
       gh pr checks <PR>

   分页拉到的文件名条数必须等于 `changedFiles`；按完整列表核对改动文件数与内容，不以第一页代替全量。

3. 按清单逐条给结论，不允许只写 LGTM。
4. 只要发现潜在问题就 request changes：

       gh pr review <PR> --request-changes --body "阻断项：...；建议：..."

   没有 approve 权限时用 gh pr review <PR> --comment --body "..." 即可，不强制 --approve。
5. 修复后重新盲审；无阻断项即可合并（作者可自行 squash）。

### Review 清单

- [ ] 关联 issue，issue 与改动一致。
- [ ] 只有一类修改；无混入的无关重构/格式化。
- [ ] 手写部分改动 ≤20 个文件（三个生成目录与 `web/public/archive/fonts/` 下 `.woff2` 分片不计入；纯文档 PR 豁免文件数）；改动清单已按完整分页核对且与 GitHub `changed_files` 一致；行数不限，但单文件 >500 行会告警，>800 行直接失败。
- [ ] file-size 警告文件是否被触碰；>800 行是否拆分。
- [ ] CI 全绿：backend / frontend / ui-contract / file-size / contract / pr-guard / e2e（e2e 也是 required check）。
- [ ] review 评论晚于最新 commit、由非 PR 作者提交且无未解除（未被同一评审人更晚有效批准解除）的请求修改；push 后已重新独立 review。
- [ ] 不确定的问题已 ask 并记录；没有未经确认的假设。
- [ ] 有测试；bug 修复有复现测试；无占位/未使用代码。
- [ ] 输入/上传/鉴权/SQL/密钥等安全边界无缺口。
- [ ] 文档/AGENTS 同步；无机器绑定信息。
- [ ] 有潜在问题就 request changes，禁止合并。

## 5. CI 门禁

| Job | 作用 |
| --- | --- |
| backend | gofmt / 分层（import 方向）/ vet / test -race / build |
| frontend | 每套前端分别跑 format / lint / typecheck / test / build |
| ui-contract | 控件库、Dev Room、注册名、接线检查（按变种/每套前端分别跑） |
| file-size | 单文件 >500 警告，>800 失败（git 跟踪源码，排除 `.d.ts` / 三个生成目录，`backend/internal/httpapi/previewassets/model-viewer.min.js` 按 sha256 校验）；脚本自检 + 对象/单一出处/反例/松点/契约描述/文档引用/部署/容器/变种/形态门禁 |
| contract | 契约（目录表引用一致）、表结构静态检查、可变常量锚点、迁移门禁、**契约兼容**、**真库校验** |
| pr-guard | issue 关联、单一标题、完整分页改动清单核对（抓取前后快照与事件 `head.sha` / `changed_files` 一致、无重复路径，失败/截断/版本漂移/不一致直接红）、手写部分 ≤20 文件（生成物与 `web/public/archive/fonts/` 下 `.woff2` 分片不计，纯文档 PR 豁免文件数，行数不限）、必须存在晚于最新 commit、由非 PR 作者提交且结论落地的有效 review 评论（分页读取；普通短评不覆盖有效评审，但不忽略新的阻断、撤销、过期或结论格式错误；仅同一评审人时间严格更晚、结论完整且校验通过的 APPROVED 解除本人较早的 CHANGES_REQUESTED，不影响他人阻断） |
| e2e | 浏览器用例（真 Chromium + 真 API + 真 PG）：六个页面能打开、跳转落点对、代理没漏配，以及投稿→审核→发布→公开可见整条闭环。**required check** |

- required checks：backend、frontend、ui-contract、file-size、contract、pr-guard、e2e（三个长期分支都启用）。`contract` 自 2026-11-01 起加入（ruleset `protect-dev` / `protect-main-release` 同步更新）。
- **`e2e` 是 required check**（ruleset `protect-dev` / `protect-main-release` 实物）：它要同时拉起 postgres + Go API + vite 三件套，链最长、最易抖，但红了挡 PR；失败先下载 `e2e-report` 工件里的 `trace.md`。
- 所有 job 失败时会输出指引，要求先读本文件。

### 接口契约

`api/openapi.yaml` 是接口的唯一事实源。改接口的顺序固定，不要反过来：

```bash
# 1. 改契约
$EDITOR api/openapi.yaml
# 2. 重新生成（需要 oapi-codegen 在 PATH 上，安装见 api/README.md）
npm run gen:api:go
npm run gen:api:web
# 3. 再改实现
```

CI 会重新生成一遍并 `git diff --exit-code backend/internal/api`（以及 `web/src/api/gen`、`backend/internal/store`）——产物与契约不一致就红。
这条是为了让「禁止手改生成目录」不靠自觉，和真库校验是同一个思路。

### 本地跑集成测试（可选）

后端有依赖 PostgreSQL 的集成测试。**默认不需要装库**：没设 `TEST_DATABASE_URL` 时它们会 skip
并打印原因，`go test ./...` 依然全绿。

想本地真跑：

```bash
docker compose up -d db          # 或自备 PostgreSQL 18
npm run db:up                    # 跑基线 + 待应用的迁移
npm run db:seed                  # 灌开发种子（30 条作品，含 6 条边界行；可反复跑）
TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/deepdemos?sslmode=disable \
  go test ./... -run Integration
```

CI 里用 `services: postgres` 起库（`backend` job），先灌 `db/schema/*.sql` 再跑
`go test -race ./...`，所以**集成测试只在 CI 强制执行**。这是有意的取舍：不为少数人要跑的
测试强迫所有人装数据库。代价是可能出现「本地绿、CI 红」——承担方式就是这一句：
CI 红时先看是不是集成测试，再判断是不是自己的改动引起的。

增删表结构后要同步确认 CI 里灌得进去：`db/schema/*.sql` 是被**逐个文件** `psql -f` 的，
顺序错、缺扩展都会在 `准备测试库` 那一步红。

### contract job 里的三类校验

| | 证明什么 | 不证明什么 |
| --- | --- | --- |
| 静态（`check-contracts` / `check-schema` / `check-constants`） | 文件之间互相对得上：权限键绑全 admin、文档引用的目录表行存在、`db/schema` 与文档里的表名一致、运行手册每个锚点还在 | 数据库**真的会拒绝**某条非法数据 |
| 兼容（`check-api-compat`） | 生成出来的 Go 类型表面与基线相比**没有破坏性变更**：没删字段、没删枚举值、没把可空改必填、没删端点 | 同名改语义（`page` 从 1 起改 0 起）、约束收紧（`maxLength` / `maximum`）、加枚举值导致客户端 `switch` 不穷尽——这三类必须靠 review 看，判定细节见 [`api/COMPATIBILITY.md`](../api/COMPATIBILITY.md) |
| 真库（`verify-schema`） | 把 `db/schema/*.sql` 灌进 PostgreSQL 18（PGlite wasm），逐条断言：白名单外键、值类型、枚举、级联删除、审计路由模板、结构性上限 | 业务代码怎么用这些表；性能；事务边界；`90-extensions.sql`（PGlite 无 contrib，该文件在缺扩展的环境整块跳过） |

写「某个约束一定生效」这类结论时，**只有真库校验算证据**；静态门禁只能证明「这条约束在文档和 SQL 里都写着」。

- CI 红处理顺序：建 issue → 切分支修复 → PR 用 Fixes #N 关联 → 本地检查 + CI 绿 → 走 review。

门禁每一种都有它**证明不了**的东西（`check-constants` 不证明值没变、`check-api-compat` 抓不到同名改语义……）。这些边界集中在 [`已知松点.md`](已知松点.md) 里，发现新的就加一条。
- CI 红、review 未通过、issue 未关联时禁止合并；管理员也不例外。

## 6. 每周自查（不靠心情）

定时任务：`.github/workflows/weekly-audit.yml`，每周一 09:00（北京时间）跑一次，也可 `workflow_dispatch` 手动触发。

它只做三件**机械可判**的事（`node scripts/weekly-audit.mjs`）：

1. **门禁还绿不绿**：自己跑一遍单一出处 / 反例矩阵 / 契约兼容 / 契约 / 常量 / 标准对象 / 迁移 / 分层八道静态门禁，不信上一次 CI 的记忆；
2. **文档漂移**：`docs/已知松点.md` 里用反引号引用的仓库路径还在不在。松点写「判定在某个文件里」，而那个文件被移走了，这条松点就变成假的——一个不存在的文件比一条过期松点更糟，读者会去找它，然后怀疑整份文档；
3. **债务存量**：单一出处基线里还欠着多少处副本，按规则分组记账。

只在**有真问题**（门禁红 / 有失效引用）时建 issue，且复用同一个 open issue 追加评论，不把噪音搬进 issue 列表。债务存量只记录、不建 issue——那道门禁只防「变多」，不要求清零。

> 它**能证明**：文档里引用的文件真的还在；门禁在没人推动的情况下仍然是绿的。
> 它**不能证明**：某条松点还该不该留着。那需要人判断，脚本不假装能判断。


## 7. 合并

满足全部条件才能合并：

1. 关联 issue；
2. CI 全绿（required checks）；
3. review 结论已回复在 PR，且明确“无阻断项”；
4. 无 unresolved threads；
5. 只有一类修改，规模未超限。

ruleset 强制合并方式：dev 只允许 squash；main / release 只允许 merge commit。合并后删临时分支，release 打 tag。
