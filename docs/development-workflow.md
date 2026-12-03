# 从 Issue 到开发环境

本流程供**后续实施**使用。真实 Issue 负责领取、依赖与进度，仓库卡负责规格和验收，PR 负责审查和集成。命令中的变量使用本次实际值。仓库维护者已在 [AGENTS.md](../AGENTS.md) 授权本仓库所有实施会话直接办理建单、提交、推送、审查、合并、共享开发部署、Issue 结项及相关目录清理。按本次任务的明确限制执行。纯问答和规划沿用其任务范围。

<a id="bootstrap"></a>
## 启动条件

2026-12-01 核验时，origin 指向 `xingjianxu/labtrack`，Issues 已开启，仓库提供 Task、Feature 和 Bug 类型。本地尚无提交，远程尚无分支。首次启动由维护者将获准的文档纳入预期默认分支，确认能从 origin 拉取基线。领取前运行 `git status --short --branch`、`git remote -v`、`git ls-remote --symref origin HEAD`、`gh auth status` 和 `gh repo view --json nameWithOwner,url,defaultBranchRef`。若远端已有历史，先核对差异。实施授权、仓库身份和基线确认后，从[第一张卡](tasks/README.md#host-runtime)开始。

基线应忽略主工作区的 `.worktrees/`；若首卡开始时尚无版本化忽略规则，协调者先在主仓库本地的 `info/exclude` 加入根目录模式 `/.worktrees/` 并核验，首卡再在任务分支引入正式规则。不因忽略项或首个契约尚未建立而要求所有卡提前实现工具链。

## 建单、取号与领取

1. 协调者读[计划](plans/rebuild-v1.md)、[任务索引](tasks/README.md)和待编号卡。先查索引，再执行 `gh issue list --state all --search '关键词 in:title,body'`，换业务名、同义词查已关 Issue 和相关 PR。查重命令失败时应重试；若已存在同一交付项，则接续原 Issue 并对照任务卡核对验收条件。
2. 按直接前置顺序建单。将卡片的目标、范围、依据、步骤、验收及验证方式写入 UTF-8 正文文件。执行 `gh issue create --type "$issue_type" --title "$title" --body-file "$body_file"`，Type 按卡填 Feature 或 Task，缺陷用 Bug。有前置时附加 `--blocked-by "$prerequisites"`，值为逗号分隔的真实 Issue 编号。从返回 URL 取**真实十进制编号**，用 `gh issue view "$issue" --json number,url,title,body,issueType,blockedBy` 核对正文、类型和全部直接前置。缺失的关系可用 `gh issue edit "$issue" --add-blocked-by "$prerequisite"` 逐一补录并读回。遇到权限问题先记录失败操作和恢复条件。
3. Issue、卡和分支一一对应。取号后把 `docs/tasks/pending/<slug>.md` 移为 `docs/tasks/<编号>.md`，更新相对链接、标题 `# #<编号> <标题>`、Issue URL、Type、前置编号、分支和 Worktree 实值；更新索引里该 slug 的链接，**保留其锚点**。只维护这张原卡。为避免多卡并行修改索引产生合并冲突，提供两条可选路径：
   - **批次取号文档 PR（推荐）**：协调者按实施批次一次性建单取号，在独立文档分支中批量将本批卡片移至 `docs/tasks/<编号>.md` 并统一更新索引，通过文档 PR（普通引用，不关闭 Issue）先行合入默认分支，再从最新默认分支为各卡创建独立业务 Worktree；
   - **单卡分支取号**：在单卡独立分支中移动该卡并更新索引（可先合入任务卡文档 PR 再实施）；同一发行批次多人同时改索引须串行合入。
4. **单一协调者串行分配**。领取前同时查 assignee、开工／交接评论、已关联分支、PR、现存 Worktree 和前置的实际合并／部署回写。若多 Agent 共用同一 GitHub 登录，assignee 不能区分会话，以协调者发出的唯一会话领取记录为准。先登记“由谁／会话标识、何时、预期改动范围、前置已交付”，再让该 Agent 开工；有存续领取只可显式交接，不能以评论时间早晚抢占。另查并行迁移、接口、组件与锁文件落点。即使 Issue 已随合并自动关闭，若缺少必需的开发部署验收，仍须标记“待部署”，后续依赖卡继续等待。
5. 规格变动影响验收时，按维护者已给出的要求更新业务规则或架构、原卡、Issue 正文和受影响的依赖。运行进度、当前阻塞与恢复条件记录在 Issue。提案、测试失败或外部权限缺失不可悄悄变为新的业务要求。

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

首张运行基础卡在本仓库建立测试、构建和部署入口，登记所需工具、配置、命令及首次实测结果。入口建立后，按卡范围跑 Rust 格式、Clippy、单元／SQLx 集成、契约样例校验及客户端重生成、Web 类型／组件／构建、关键浏览器场景，记录实际命令、输出、运行 ID 与未覆盖项。纯文档卡复核本库内的链接和锚点、规则与验收场景、任务索引及 `git diff --check`。禁止向共享开发数据库写入测试或演示数据。共享开发环境仅做只读验证，涉及数据写入、并发、失败注入、回退或清理的验证使用 `tools/test-run` 分配的隔离测试环境。

<a id="web-route-workflow"></a>
### 开发与验证 Web 路由

新增页面时，把 URL 入口放在 `apps/web/src/routes/`，把页面、表单和可复用的读取请求放在 `apps/web/src/features/` 对应业务域。以项目台账为例，列表入口复用栏目名称和图标，详情入口用 `Route.useParams()` 取得 `projectId` 并传给页面，列表与详情的数据读取都在成果域的 `queries.ts`。[列表入口](../apps/web/src/routes/projects.index.tsx) · [详情入口](../apps/web/src/routes/projects.$projectId.tsx) · [业务页面](../apps/web/src/features/results/ProjectsPage.tsx) · [项目查询](../apps/web/src/features/results/queries.ts)

在路由的 `staticData` 中声明面包屑标题和可访问的上级。需要按身份限制入口时，使用 `access` 标记，由根路由结合当前会话处理跳转或权限提示。新增侧栏栏目时，在布局里登记名称、地址和图标，并让侧栏与面包屑引用同一项。[根路由](../apps/web/src/routes/__root.tsx) · [栏目定义](../apps/web/src/layout/navigation-routes.tsx) · [侧栏布局](../apps/web/src/layout/AppShell.tsx)

新增、重命名或删除路由文件后，从仓库根目录执行以下命令。Vite 插件生成 `apps/web/src/routeTree.gen.ts`，将其与路由源文件一起提交。`pnpm web:check` 运行访问规则测试和 TypeScript 检查。

```bash
pnpm install --frozen-lockfile
pnpm --filter @labtrack/web exec vite build
pnpm web:check
```

验证会话跳转、深链接或历史导航时，构建当前版本并在隔离实例运行浏览器用例。Playwright 使用已安装的 Chromium，也可用环境变量 `LABTRACK_CHROMIUM` 指定宿主 Chromium 可执行文件。[浏览器用例](../apps/web/tests/navigation.spec.ts)

```bash
tools/build-release
set -a
source /data/labtrack/test.env
set +a
tools/test-run tools/test-web-routes
```

### 宿主运行命令

宿主提供 Git、Bash、Python 3、Rust/Cargo、Node.js、pnpm、PostgreSQL 客户端、curl、ss 和 process-compose。pcwrap 由仓库的 pnpm 锁文件安装。宿主版本见[运行环境](architecture.md#dev-entry)。

开发库为 `labtrack_rebuild_dev`，宿主用户 `xingjian` 经 `/run/postgresql` 的 peer 认证连接，拥有该库并执行 SQLx 迁移。宿主在 `/data/labtrack/dev/` 提供可写的 `uploads/`、`backups/` 和仅运行用户可读写的 `runtime.env`（0600）。该文件使用 Bash 赋值语法，本机配置如下。

```bash
LABTRACK_DATABASE_URL='postgresql://xingjian@localhost/labtrack_rebuild_dev?host=/run/postgresql'
LABTRACK_TLS_CERT='/var/lib/acme/wlab.132140.xyz/fullchain.pem'
LABTRACK_TLS_KEY='/var/lib/acme/wlab.132140.xyz/key.pem'
```

任务截止日按 `LABTRACK_TASK_TIME_ZONE` 指定的 PostgreSQL 时区计算，默认 `Asia/Shanghai`。

专用测试角色 `labtrack_rebuild_test` 具有 LOGIN、CREATEDB 权限，无超级用户权限。其维护连接指向同一宿主的 `postgres` 库，由 `/data/labtrack/test.env`（0600）提供 `LABTRACK_TEST_ADMIN_URL`。测试根目录 `/data/labtrack/test/` 归运行用户所有，权限 0700。在检出根目录执行以下门禁。

```bash
pnpm install --frozen-lockfile
pnpm api:check
pnpm web:check
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --workspace --locked
tools/build-release
set -a
source /data/labtrack/test.env
set +a
python3 -B tools/tests/test_host.py
tools/test-run tools/test-runtime
```

`tools/build-release` 将当前 Git SHA 编入 Rust 和 Web，输出 `bin/labtrack-server` 和 `apps/web/dist/`。`tools/test-run COMMAND [ARG...]` 为子进程提供全新 PG 库、上传／备份／输出目录及回环端口 15102–15109，打印运行 ID，并在命令退出后核对数据库名、库主、库注释及路径再回收。异常中断遗留的租约可在加载测试配置后执行 `tools/test-clean RUN_ID` 重试。若建库与写入库注释之间断线，工具保留运行 ID 与本次目录。清理器会拒绝删除无标记的库；由宿主管理员依据运行日志、确切库名、实际库主和创建记录确认归属后，补回对应的 `labtrack-test:<运行ID>` 库注释，再用原 ID 回收。

`tools/test-runtime` 在租约内执行两次迁移和两次启动，核对同源静态字节、版本、数据库健康和持久文件。

```bash
tools/deploy "$target_sha" --require "$merge_sha" --build-only
tools/deploy "$target_sha" --require "$merge_sha"
curl --fail --silent https://wlab.132140.xyz:15101/api/health
curl --fail --silent https://wlab.132140.xyz:15101/api/version
ss -ltnp '( sport >= :15100 and sport <= :15109 )'
```

两个参数使用完整 40 位提交号，省略 `--require` 时按目标 SHA 验收。部署取得 `/data/labtrack/dev/deploy.lock` 后刷新 `origin/master` 并核对祖先关系。`--build-only` 在 `releases/<SHA>/` 建立 detached 候选检出，按两份锁文件构建并核对开发连接和持久目录。启用新版本时先校验实际 SQLx 迁移版本，再用该检出的 `pnpm exec pcwrap` 启动，HTTPS 健康、版本、页面及 JavaScript 字节核验通过后原子更新 `current`。切换中断时用同一部署命令重试，脚本依据 `activating.json` 与监听进程的工作目录恢复。宿主重启后，若控制端口与应用端口均空闲，普通部署命令先重启 `current` 并核对健康。当前版本已包含目标 SHA 时直接复核。进程状态可在 `/data/labtrack/dev/current/` 运行 `pnpm exec pcwrap process get labtrack --address 127.0.0.1` 查看。控制端口为 `127.0.0.1:15100`，Axum 在 15101 提供统一 HTTPS 入口。

普通部署在切换完成并核验健康后，于部署锁内清理其余受管发布目录和旧 SHA 对应的构建日志。`--build-only` 的候选可从 Git 重建，下一次成功部署会清理未启用的候选。构建、切换或健康检查失败时保留现有的恢复版本。清理中断后重跑普通部署命令继续回收。数据库、运行配置、上传、业务备份和构建缓存存放在发布目录之外。

2026-12-01 的隔离实测中，两个独立 Worktree 同时写读各自的 SQL 表和文件标记，使用 15103、15104 两个回环端口，退出后两库、两目录均已回收。误配开发库时清理被拒绝。构建失败、陈旧候选、健康失败和切换中断的场景已通过 `tools/tests/test_host.py`。应用提交 `2bc2a818e492d6cf2f5ec93351f6f8d99286ffb7` 在 15103 通过 SQLx 迁移 1、重启、资源字节和健康／版本核验。共享部署的最终合并 SHA 与 HTTP 结果回写 [Issue #1](https://github.com/xingjianxu/labtrack/issues/1)。

### 首位管理员与宿主恢复

在当前部署目录运行 `tools/run-dev bootstrap-admin --new "姓名" "登录邮箱"` 可建专职人员档案、开户并授予管理员角色。已有档案使用 `tools/run-dev bootstrap-admin --person "人员UUID"`，尚未开户时追加登录邮箱。命令在同一事务核实当前没有可用的在组管理员，记录宿主操作审计并输出 JSON。对需设密的账号，操作者将输出中的 `setupUrl` 线下交给本人；已设密账号沿用原凭据。共享配置可通过正整数秒数 `LABTRACK_SETUP_TTL_SECONDS` 和 `LABTRACK_SESSION_TTL_SECONDS` 设置设密链接与会话有效期，默认分别为 86400 和 604800 秒。

### 账号安全与审计

管理员在成员名册打开“账号管理”，可启停账号、强制下线、生成重置链接或切换为该成员。重置链接由配置的对外根地址生成，限时由正整数秒数 `LABTRACK_RESET_TTL_SECONDS` 控制，默认 3600 秒。重新发放会作废上一份链接。管理员线下核实身份后将链接交付本人。

已切换会话按目标权限使用业务和文件。若页面提示“当前代办身份已失效”，选择“退出切换”恢复本人当前权限。本人会话已失效时需重新登录。管理员可在“登录与操作日志”按真实及有效操作者、目标、时间和结果追查记录。宿主隔离验收入口为 `tools/test-run tools/test-account-security`。

### 受保护附件的宿主配置

文件服务使用 `LABTRACK_UPLOAD_DIR` 下的 `staging/` 暂存上传字节，使用 `objects/` 保存不可变对象。静态站点目录须与上传根目录分开。首次启动时，服务将数据库与空文件根目录配对，标识保存在数据库及上传根下的 `.files-identity`。启动回收、读写附件都核对这对标识。服务仅在标识吻合后回收中断的暂存文件和无记录的对象。数据库暂不可用时稍后重试；恢复数据时应配套恢复根目录及其标识。替换和解绑由业务表解除引用，已登记的对象可供历史版本、导出及备份保留。

在运行环境的 `LABTRACK_FILE_POLICIES` 中按已注册的 `domain.purpose` 提供 JSON 对象。每项的 `maxBytes` 是正整数字节上限，`mediaTypes` 是允许的 MIME 类型数组。例如，业务卡注册汇报课件后可配置：

```sh
LABTRACK_FILE_POLICIES='{"presentation.slides":{"maxBytes":20971520,"mediaTypes":["application/pdf","application/vnd.openxmlformats-officedocument.presentationml.presentation"]}}'
```

文件服务支持核对 PDF、PNG、JPEG、GIF、WebP、ZIP 及 Office Open XML 的 DOCX、PPTX、XLSX 文件签名。业务域实现 `FileDomain`，用外键连接实际业务记录和 `labtrack.file`，在当前事务锁定授权所依据的记录并复核有效身份与读写引用。配置仅控制已注册用途的类型及大小；空注册表拒绝所有归属。启用新的用途时在对应领域卡中增加注册、策略和验收场景。

著作证明材料在 `LABTRACK_FILE_POLICIES` 配置 `book.cover`、`book.back_cover`、`book.copyright_page`、`book.contents`、`book.first_page`，每项限 `application/pdf`，大小上限由目标环境提供。宿主隔离验收入口为 `tools/test-run tools/test-books`。

### 佐证产物与持久作业

共享入口使用 `/data/labtrack/dev/output`，隔离租约提供独立的 `LABTRACK_OUTPUT_DIR`。服务在其中按数据库标识建立私有目录，每次领取使用独立暂存文件；成功的 PDF 按作业 ID 发布。上传、Web、备份与输出目录各自独立。预览验证当前引用、文件 SHA-256 与 PDF 可读性，生成与发布前均重查当前有效账号、目标及选择快照。

在 `runtime.env` 中以 `LABTRACK_EVIDENCE_FONT_PATH` 指定可嵌入的中文字体。共享入口默认用 `fc-match -f '%{file}' Unifont` 解析宿主字体。 `LABTRACK_EVIDENCE_PREVIEW_TTL_SECONDS` 默认 900，`LABTRACK_EVIDENCE_RESULT_TTL_SECONDS` 默认 86400，`LABTRACK_JOB_LEASE_SECONDS` 默认 30。结果到期即拒绝下载，服务每 5 秒回收过期结果及失去租约的暂存文件。

每个进程串行执行佐证作业，最多同时处理两次预览或入队核对，PDF 解析与拼接共用三个阻塞任务许可。所选当前引用累计的源文件长度上限由 `LABTRACK_EVIDENCE_MAX_SOURCE_BYTES` 设置，默认 268435456 字节；超过容量时显示服务反馈，保留所选材料。四个数值配置均取正整数。队列的 `kind` 和 `request_key` 共同判重；`jobs/lease.rs` 提供领取、续租、持令牌的发布事务、成功与失败终结，供备份等领域沿用。结果获取须按各领域资格鉴权。

宿主隔离验收入口为 `tools/test-run tools/test-evidence`。用仅属于本次租约的数据库触发器在发布事务中断服务，重启后核对尝试次数、同一作业 ID 及唯一产物。

## 提交、PR 和普通合并

显式暂存本卡路径，核对差异、未跟踪文件和敏感值。提交标题用 `<type>(<scope>): <中文摘要>`，正文末尾用 `Refs: #<编号>` 关联 Issue。Agent 参与提交时，使用真实的 Git 作者，在同一尾注块中依次填写以下三行，尾注之间不留空行。以 Codex 为例，其他代理填写自己的署名，模型名取自实际执行会话。仓库已有提交钩子时检查生成结果，避免重复署名。

```text
Refs: #<真实编号>
Co-authored-by: Codex <codex@openai.com>
Model: <实际模型名>
```

验证通过后推送任务分支并创建 PR。正文写明 Issue 与卡、实测 head 和 base SHA、成功与拒绝场景、验证命令和结果、未覆盖项及独立审查结论。使用 `Refs: #<编号>` 引用 Issue，部署验收后结项。

```bash
git -C "$tree" push -u origin "$branch"
gh pr create --base "$base" --head "$branch" --title "$title" --body-file "$body_file"
gh pr view "$pr" --json headRefOid,baseRefName,baseRefOid,state,mergeCommit
```

由独立审查者对照验收、diff 和授权复核。head 变化或 base 前进后同步、解决冲突并重跑受影响门禁。远端检查为空不能代替本地证据。核验通过后直接用普通 merge commit 合并，以 `gh pr merge "$pr" --merge --match-head-commit "$verified_head"` 锁定实测 head。若本次明确要求先看 PR，停在待审。禁止绕过保护或直推默认分支。

**中间 PR 合入后继续原 Issue。** GitHub 可能在关联开发分支的 PR 合入时自动关闭 Issue。合入后核对状态，仍有剩余阶段时重新打开被提前关闭的 Issue。回写本阶段的 PR、SHA 和验证结果，保留领取记录、本地分支和任务 Worktree。完成主线复核与开发部署后，在干净任务分支上将基线快进到最新默认分支（不能快进时先查明分歧）。如果远程自动删除了关联分支，核对并通过 `gh issue develop` 按原名重建关联、重新设置上游，再开始下一阶段。整卡验收后再关闭 Issue 并清理任务目录。

## 主线复核、开发部署和清理

确认 PR 已合入预期 base，记录合并 SHA。主工作区干净且在默认分支时 fetch 并 `git pull --ff-only origin "$base"`。无法快进或有无关改动时保留现场。运行适用的主线复核，随后部署默认分支最新提交，以 `--require` 指定本次合并 SHA。纯文档任务同样部署。部署锁内确认目标包含本次合并和当前运行提交，运行版本已包含目标时直接复核，分叉或陈旧候选先重新选取。核查健康、版本、发布目录和卡上的场景。失败时保留任务 Worktree，回写待部署状态和恢复条件，诊断后修复或重试。如 GitHub 已提前关闭 Issue，验收未完成时重新打开。

整卡最终 PR 验收后，将 PR 链接、已合并 SHA、验收结果、实际部署 SHA 和健康检查回写原 Issue。确认问题已解决后关闭 Issue，并核对远程状态。随后清理自己的任务：

```bash
git -C "$tree" status --short --untracked-files=all
git -C "$tree" status --short --ignored
git -C "$project_root" merge-base --is-ancestor "$branch" "$base"
```

确认无待保留的未提交／忽略文件且祖先检查成功，再顺序执行 `git -C "$project_root" worktree remove "$tree"`、`git -C "$project_root" branch -d "$branch"`、`git -C "$project_root" worktree list`。检查远程已合并分支是否按仓库策略清理。删除失败先调查，不强制删除或清理其他任务资源。

### 备份与隔离恢复

在运行配置中用 `LABTRACK_BACKUP_TIME`（24 小时制 `HH:MM`）、`LABTRACK_BACKUP_TIME_ZONE`（PostgreSQL 时区名）和 `LABTRACK_BACKUP_RETENTION_DAYS` 设置每天的执行时刻和定时归档保留天数。默认分别为 `03:00`、`Asia/Shanghai`、`30`。服务在当日时刻到达后补领当日计划；重启沿用该时段的作业 ID。每轮清理保留最新成功的定时包及全部手动包、恢复前包。宿主须提供与数据库兼容的 `pg_dump` 与 `pg_restore`。

原地回退使用独立配置 `LABTRACK_RESTORE_ADMIN_URL`，连接同一 PostgreSQL 集群的 `postgres` 维护库。该角色需要 LOGIN、CREATEDB，以及为现用库主创建候选库、重命名和删除本次交换库的权限。应用连接使用 `LABTRACK_DATABASE_URL`，须能读取全库进行转储；候选库以原库主创建并由应用角色还原。缺少维护连接时，管理员仍可创建并下载备份。备份目录保存私有归档、实例锁与切换日志，应与上传、临时产物及 Web 目录分离。首次回退将现有 `uploads` 实目录原子交换为私有 `.labtrack-uploads/<UUID>` 下的受管链接，后续回退原子更新此链接。

单独取回资料时，提前分配独立空数据库与空文件根，设置目标环境的 `LABTRACK_DATABASE_URL`、`LABTRACK_UPLOAD_DIR`，以该数据库所有者执行以下命令。工具校验包格式、清单、表和不可变文件，成功后可从目标根的 `objects/<storage_key>` 取回文件，或以独立的备份及输出目录启动该副本。失败的临时目标可由其分配者按原所有权与标记回收。

```bash
bin/labtrack-server restore-into "$archive"
```

完整验收在加载测试维护配置后运行 `tools/test-run tools/test-backups`。该入口额外租用一个独立目标库进行单项取回；原地回退、实际中断和 PDF 再生成均在测试租约内完成。源库与候选库改名在一个维护事务内执行；程序重启先按备份目录中的 `switch.json` 核验数据库 OID 和文件根标记，完成回滚或已提交切换，再开放业务请求。若宿主在建候选库和持久登记其 OID 之间中断，程序保留无法证明归属的候选库并输出其名称，运维者可从日志和库主核实后回收。
