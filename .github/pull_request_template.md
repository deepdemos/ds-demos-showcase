## 关联 issue

Closes #

## 变更类型（只能选一类）

- [ ] feat
- [ ] fix
- [ ] refactor
- [ ] docs
- [ ] chore
- [ ] test
- [ ] perf
- [ ] build
- [ ] ci

## 为什么 / 影响面

- 为什么需要这个改动：
- 影响面（API / DB / 部署 / 安全）：

## 范围

一个 PR 只做一类修改；`pr-guard` 只限**手写部分**改动文件数 ≤20（生成目录 `backend/internal/api/`、`backend/internal/store/`、`web/src/api/gen/` 与 `web/public/archive/fonts/` 下 `.woff2` 字体分片不计入；改动全部位于 `docs/` 下时豁免文件数上限，混入其它路径即恢复校验）；`pr-guard` 不限行数，单文件 >500 行告警、>800 行失败由 `file-size` 管（详见 `docs/development-workflow.md`）。
必要的配套文档可以与代码同 PR，但必须在范围里说明，不能夹带无关改动。

## 验证

    # 实际执行的命令与结果

## 风险 / 未覆盖

## Review

- [ ] 已由独立 reviewer 盲审（见 docs/development-workflow.md），并用 `gh pr review` 回复在 PR（CI pr-guard 检查）
- [ ] review 评论晚于最新 commit；push 后已重新 review
- [ ] 不确定的问题已 ask 并记录，没有未经确认的假设
- [ ] 无潜在问题；有则 request changes，禁止合并
