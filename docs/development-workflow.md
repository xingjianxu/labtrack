# 从 Issue 到开发环境

本流程供**后续实施**使用。真实 Issue 负责领取、依赖与进度；仓库卡负责规格和验收；PR 负责审查和集成。所有命令块中的变量均需由操作者用本次实际信息填入。按照所在会话授权操作；纯计划交付不会自动启动建单、推送或部署。

<a id="bootstrap"></a>
## 启动条件

2026-12-01 核验时，origin 指向 `xingjianxu/labtrack`，Issues 已开启，仓库提供 Task、Feature 和 Bug 类型。本地尚无提交，远程尚无分支。首次启动由维护者将获准的文档纳入预期默认分支，确认能从 origin 拉取基线。领取前运行 `git status --short --branch`、`git remote -v`、`git ls-remote --symref origin HEAD`、`gh auth status` 和 `gh repo view --json nameWithOwner,url,defaultBranchRef`。若远端已有历史，先核对差异。实施授权、仓库身份和基线确认后，从[第一张卡](tasks/README.md#host-runtime)开始。

基线应忽略主工作区的 `.worktrees/`；若首卡开始时尚无版本化忽略规则，协调者先在主仓库本地的 `info/exclude` 加入根目录模式 `/.worktrees/` 并核验，首卡再在任务分支引入正式规则。不因忽略项或首个契约尚未建立而要求所有卡提前实现工具链。

## 建单、取号与领取

1. 协调者读[计划](plans/rebuild-v1.md)、[任务索引](tasks/README.md)和待编号卡。先查索引，再执行 `gh issue list --state all --search '关键词 in:title,body'`，换业务名、同义词查已关 Issue 和相关 PR。查重命令失败时应重试；若已存在同一交付项，则接续原 Issue 并对照任务卡核对验收条件。
2. 获准后按直接前置顺序建单。将卡片的目标、范围、依据、步骤、验收及验证方式写入 UTF-8 正文文件。执行 `gh issue create --type "$issue_type" --title "$title" --body-file "$body_file"`，Type 按卡填 Feature 或 Task，缺陷用 Bug。有前置时附加 `--blocked-by "$prerequisites"`，值为逗号分隔的真实 Issue 编号。从返回 URL 取**真实十进制编号**，用 `gh issue view "$issue" --json number,url,title,body,issueType,blockedBy` 核对正文、类型和全部直接前置。缺失的关系可用 `gh issue edit "$issue" --add-blocked-by "$prerequisite"` 逐一补录并读回。遇到权限问题先记录失败操作和恢复条件。
3. Issue、卡和分支一一对应。取号后把 `docs/tasks/pending/<slug>.md` 移为 `docs/tasks/<编号>.md`，更新相对链接、标题 `# #<编号> <标题>`、Issue URL、Type、前置编号、分支和 Worktree 实值；更新索引里该 slug 的链接，**保留其锚点**。只维护这张原卡。为避免多卡并行修改索引产生合并冲突，提供两条可选路径：
   - **批次取号文档 PR（推荐）**：协调者按实施批次一次性建单取号，在独立文档分支中批量将本批卡片移至 `docs/tasks/<编号>.md` 并统一更新索引，通过文档 PR（普通引用，不关闭 Issue）先行合入默认分支，再从最新默认分支为各卡创建独立业务 Worktree；
   - **单卡分支取号**：在单卡独立分支中移动该卡并更新索引（可先合入任务卡文档 PR 再实施）；同一发行批次多人同时改索引须串行合入。
4. **单一协调者串行分配**。领取前同时查 assignee、开工／交接评论、已关联分支、PR、现存 Worktree 和前置的实际合并／部署回写。若多 Agent 共用同一 GitHub 登录，assignee 不能区分会话，以协调者发出的唯一会话领取记录为准。先登记“由谁／会话标识、何时、预期改动范围、前置已交付”，再让该 Agent 开工；有存续领取只可显式交接，不能以评论时间早晚抢占。另查并行迁移、接口、组件与锁文件落点。即使 Issue 已随合并自动关闭，若缺少必需的开发部署验收，仍须标记“待部署”，后续依赖卡继续等待。
5. 规格变动影响验收时，先由负责方确认，再更新业务规则或架构、原卡、Issue 正文和受影响的依赖；只把运行进度、当前阻塞与恢复条件写在 Issue。提案、测试失败或外部权限缺失不可悄悄变为新的业务要求。

## 建立或接续 Worktree

从本项目主工作区或链接 Worktree 均可定位主仓库。以下命令适用于普通非裸主仓库，`issue` 填真实编号，`slug` 取自任务索引。

```bash
project_root=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")
cd "$project_root"
base=$(gh repo view --json defaultBranchRef --jq '.defaultBranchRef.name')
branch="issue-$issue-$slug"
tree="$project_root/.worktrees/$issue-$slug"
git status --short --untracked-files=all
git fetch origin
git check-ignore -v .worktrees/
gh issue develop "$issue" --list
git worktree list --porcelain
```

首建时先记录 `origin/$base` 的 SHA，并确认关联远程分支实际起点。未有关联分支才运行：

```bash
gh issue develop "$issue" --base "$base" --name "$branch"
git fetch origin "$branch"
git worktree add --track -b "$branch" "$tree" "origin/$branch"
git -C "$tree" rev-parse HEAD
```

已关联则 fetch 后复用；本地分支已存在但未检出时用 `git worktree add "$tree" "$branch"`。已有 Worktree 则查状态、取得交接后进入原目录。在 Issue 记录分支、工作区、基线和实际起点 SHA。主工作区保留给协调和主线复核；不挪用其他 Agent 的未提交文件，不嵌套 Worktree。开发可在同一 Issue 中按契约先送一个中间 PR；多个 Agent 写文件时须划分独立分支／Worktree，主责人集成，或拆为独立 Issue。严禁两人同时写同一 Worktree。

## 实现和验证

先按规则写成功／拒绝的可观测场景，以 OpenAPI 定请求、响应、错误和样例，再用同一契约实现页面和后端。涉及数据库或文件使用[宿主测试约定](architecture.md#runtime)，每次分配独立库和文件目录，测试仅清理本次资源。迁移在全新库及上一批迁移后的库运行；直接发 HTTP 请求检验授权与状态机，刷新页面后核验持久化和副作用；有文件的任务再验证直接下载链接。第一批演示实际用两个学生、两位导师区分不同身份。

首张运行基础卡在本仓库建立测试、构建和部署入口，登记所需工具、配置、命令及首次实测结果。入口建立后，按卡范围跑 Rust 格式、Clippy、单元／SQLx 集成、契约样例校验及客户端重生成、Web 类型／组件／构建、关键浏览器场景，记录实际命令、输出、运行 ID 与未覆盖项。纯文档卡复核本库内的链接和锚点、规则与验收场景、任务索引及 `git diff --check`。共享环境使用专用演示数据，并发、失败注入、回退和清理先在隔离测试环境验证。

## 提交、PR 和普通合并

显式暂存本卡路径，核对差异、未跟踪文件和敏感值。提交标题用 `<type>(<scope>): <中文摘要>`，正文末尾用 `Refs: #<编号>` 关联 Issue。Agent 参与提交时，使用真实的 Git 作者，在同一尾注块中依次填写以下三行，尾注之间不留空行。以 Codex 为例，其他代理填写自己的署名，模型名取自实际执行会话。仓库已有提交钩子时检查生成结果，避免重复署名。

```text
Refs: #<真实编号>
Co-authored-by: Codex <codex@openai.com>
Model: <实际模型名>
```

获准推送后从卡片生成 PR 正文，写明 Issue 与卡、实测 head 和 base SHA、成功与拒绝场景、验证命令和结果、未覆盖项及独立审查结论。单次完成或最终阶段 PR 写 `Closes #<编号>`，中间阶段 PR 仅作普通引用（如 `Refs: #<编号>`）。

```bash
git -C "$tree" push -u origin "$branch"
gh pr create --base "$base" --head "$branch" --title "$title" --body-file "$body_file"
gh pr view "$pr" --json headRefOid,baseRefName,baseRefOid,state,mergeCommit
```

由独立审查者对照验收、diff 和授权复核。head 变化或 base 前进后同步、解决冲突并重跑受影响门禁。远端检查为空不能代替本地证据。使用普通 merge commit，按授权以 `gh pr merge "$pr" --merge --match-head-commit "$verified_head"` 锁定实测 head。若要求先看 PR，停在待审；禁止绕过保护或直推默认分支。

**中间 PR 合入后继续原 Issue。** 回写本阶段的 PR、SHA 和验证结果，保留领取记录、本地分支和任务 Worktree。按改动性质完成相应主线复核与开发部署。核对主线确已包含中间 PR 后，在干净任务分支上将基线快进到最新默认分支（不能快进时先查明分歧）。如果远程自动删除了关联分支，核对并通过 `gh issue develop` 按原名重建关联、重新设置上游，再开始下一阶段。中间 PR 的关闭只结束这次评审；整卡验收和下面的 Issue 关闭、清理仅在最终 PR 执行。

## 主线复核、开发部署和清理

确认 PR 已合入预期 base，记录合并 SHA。主工作区干净且在默认分支时 fetch 并 `git pull --ff-only origin "$base"`。无法快进或有无关改动时保留现场。运行适用的主线复核。**运行行为、运行配置、迁移变更每次均更新共享开发环境**：使用基础卡建立的宿主部署入口，串行构建已核验的默认分支提交，确认其包含本次合并；若有后续提交，核验实际部署 SHA。部署锁内重新读取当前运行 SHA 与目标 SHA：若运行版本已包含本卡合并则复用并验收；否则仅在目标包含当前运行提交且包含本卡合并时切换，分叉或陈旧候选先停下重新选取。首次空实例单独处理。以此防止较晚收尾的旧卡将共享开发服务回退到旧版本。核查健康、版本和卡上的用户场景；失败时留工作区，回写“待部署”、实际运行版本及恢复条件，再修复／重试。纯文档变化通过链接、内容和主线检查即可。

整卡最终 PR 验收后，将 PR 链接、已合并 SHA、验收结果、实际部署 SHA 和健康检查（纯文档注明免部署）回写原 Issue，确认关闭。仅在验证完成后清理自己的任务：

```bash
git -C "$tree" status --short --untracked-files=all
git -C "$tree" status --short --ignored
git -C "$project_root" merge-base --is-ancestor "$branch" "$base"
```

确认无待保留的未提交／忽略文件且祖先检查成功，再顺序执行 `git -C "$project_root" worktree remove "$tree"`、`git -C "$project_root" branch -d "$branch"`、`git -C "$project_root" worktree list`。检查远程已合并分支是否按仓库策略清理。删除失败先调查，不强制删除或清理其他任务资源。
