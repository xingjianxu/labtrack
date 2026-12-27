# LabTrack 开发与交付约定

通用流程和提交格式见 [AGENTS.md](../AGENTS.md) 引用的两个项目级 skill。

<a id="bootstrap"></a>
## 仓库设置

GitHub 仓库为 `xingjianxu/labtrack`，默认分支为 `master`。Issue 按工作性质选择 Task、Feature 或 Bug，直接前置使用 GitHub 的 blocked-by 关系。任务分支通过 `gh issue develop` 关联，名称为 `issue-<编号>-<slug>`，独立 Worktree 位于 `.worktrees/<编号>-<slug>/`。主工作区用于协调和主线复核。

## 实现和验证

跨端变更先在 OpenAPI 定义请求、响应、错误和样例，再用同一契约实现页面与后端。从实际入口验证授权、状态变化和副作用。迁移同时覆盖空库及上一版本迁移后的库。

按 Issue 的范围运行适用检查。纯文档改动核对链接、锚点、规则一致性及 `git diff --check`。所有写入性验证使用 `tools/test-run` 分配的隔离库、文件目录及实例，共享开发环境仅做只读验证。

<a id="web-route-workflow"></a>
### 开发与验证 Web 路由

新增页面时，把 URL 入口放在 `apps/web/src/routes/`，把页面、表单和可复用的读取请求放在 `apps/web/src/features/` 对应业务域。以项目台账为例，列表入口复用栏目名称和图标，详情入口用 `Route.useParams()` 取得 `projectId` 并传给页面，列表与详情的数据读取都在成果域的 `queries.ts`。[列表入口](../apps/web/src/routes/projects.index.tsx) · [详情入口](../apps/web/src/routes/projects.$projectId.tsx) · [业务页面](../apps/web/src/features/results/ProjectsPage.tsx) · [项目查询](../apps/web/src/features/results/queries.ts)

在路由的 `staticData` 中声明面包屑标题和可访问的上级。需要按身份限制入口时，使用 `access` 标记，由根路由结合当前会话处理跳转或权限提示。新增侧栏栏目时，在布局里登记名称、地址和图标，并让侧栏与面包屑引用同一项。[根路由](../apps/web/src/routes/__root.tsx) · [栏目定义](../apps/web/src/layout/navigation-routes.tsx) · [侧栏布局](../apps/web/src/layout/AppShell.tsx)

业务页面通过 `lazyPage` 加载，页面鉴权通过后再读取模块。站内记录链接使用 `PageLink`，使普通点击走客户端路由，保留浏览器打开新标签和下载的操作。入口不可访问时区分会话失败、权限受限和未知地址。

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

实验日志在完成上述构建并加载测试配置后，使用 `tools/test-run tools/test-journals` 验证接口、编辑期限和历史版本，使用 `tools/test-run tools/test-web-journals` 验证学生与导师的浏览器操作。浏览器可执行文件沿用 `LABTRACK_CHROMIUM` 配置。验证从迁移 28 升级时，运行 `tools/test-run tools/test-journals --previous /path/to/previous/labtrack-server`。脚本在同一租约内先用旧版建立会话、任务和通知，再用新版迁移并复核原记录。

科研用例按小写卡号运行。构建候选版本并加载测试配置后，使用 `tools/test-run tools/test-research r01` 在同一租约执行 HTTP 和 Playwright 用例。启动器分别在 `tools/tests/research/` 和 `apps/web/tests/research/` 按编号查找用例，缺任一用例时失败。

验证旧版升级时，先把相邻旧版可执行文件保留在独立路径，再构建候选版本。运行 `tools/test-run tools/test-research r01 --previous /path/to/previous/labtrack-server`。启动器在同一隔离库先用旧版建立记录，再启动当前 Git 版本，核对保留的迁移校验和、重复迁移和旧记录，随后执行所选卡的 HTTP 和浏览器用例。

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

管理员在用户管理打开“账号管理”，可启停账号、强制下线、生成重置链接或切换为该成员。重置链接由配置的对外根地址生成，限时由正整数秒数 `LABTRACK_RESET_TTL_SECONDS` 控制，默认 3600 秒。重新发放会作废上一份链接。管理员线下核实身份后将链接交付本人。

已切换会话按目标权限使用业务和文件。若页面提示“当前代办身份已失效”，选择“退出切换”恢复本人当前权限。本人会话已失效时需重新登录。管理员可在“登录与操作日志”按真实及有效操作者、目标、时间和结果追查记录。宿主隔离验收入口为 `tools/test-run tools/test-account-security`。

### 受保护附件的宿主配置

文件服务使用 `LABTRACK_UPLOAD_DIR` 下的 `staging/` 暂存上传字节，使用 `objects/` 保存不可变对象。静态站点目录须与上传根目录分开。首次启动时，服务将数据库与空文件根目录配对，标识保存在数据库及上传根下的 `.files-identity`。启动回收、读写附件都核对这对标识。服务仅在标识吻合后回收中断的暂存文件和无记录的对象。数据库暂不可用时稍后重试；恢复数据时应配套恢复根目录及其标识。替换和解绑由业务表解除引用，已登记的对象可供历史版本、导出及备份保留。

在运行环境的 `LABTRACK_FILE_POLICIES` 中按已注册的 `domain.purpose` 提供 JSON 对象。每项的 `maxBytes` 是正整数字节上限，`mediaTypes` 是允许的 MIME 类型数组。汇报课件的配置示例如下。

```sh
LABTRACK_FILE_POLICIES='{"presentation.slides":{"maxBytes":20971520,"mediaTypes":["application/pdf","application/vnd.openxmlformats-officedocument.presentationml.presentation"]}}'
```

文件服务支持核对 PDF、PNG、JPEG、GIF、WebP、ZIP 及 Office Open XML 的 DOCX、PPTX、XLSX 文件签名。业务域实现 `FileDomain`，用外键连接实际业务记录和 `labtrack.file`，在当前事务锁定授权所依据的记录并复核有效身份与读写引用。配置仅控制已注册用途的类型及大小；空注册表拒绝所有归属。启用新用途时，在对应 Issue 正文中记录注册、策略和验收场景。

著作证明材料在 `LABTRACK_FILE_POLICIES` 配置 `book.cover`、`book.back_cover`、`book.copyright_page`、`book.contents`、`book.first_page`，每项限 `application/pdf`，大小上限由目标环境提供。宿主隔离验收入口为 `tools/test-run tools/test-books`。

### 佐证产物与持久作业

共享入口使用 `/data/labtrack/dev/output`，隔离租约提供独立的 `LABTRACK_OUTPUT_DIR`。服务在其中按数据库标识建立私有目录，每次领取使用独立暂存文件；成功的 PDF 按作业 ID 发布。上传、Web、备份与输出目录各自独立。预览验证当前引用、文件 SHA-256 与 PDF 可读性，生成与发布前均重查当前有效账号、目标及选择快照。

在 `runtime.env` 中以 `LABTRACK_EVIDENCE_FONT_PATH` 指定可嵌入的中文字体。共享入口默认用 `fc-match -f '%{file}' Unifont` 解析宿主字体。 `LABTRACK_EVIDENCE_PREVIEW_TTL_SECONDS` 默认 900，`LABTRACK_EVIDENCE_RESULT_TTL_SECONDS` 默认 86400，`LABTRACK_JOB_LEASE_SECONDS` 默认 30。结果到期即拒绝下载，服务每 5 秒回收过期结果及失去租约的暂存文件。

每个进程串行执行佐证作业，最多同时处理两次预览或入队核对，PDF 解析与拼接共用三个阻塞任务许可。所选当前引用累计的源文件长度上限由 `LABTRACK_EVIDENCE_MAX_SOURCE_BYTES` 设置，默认 268435456 字节；超过容量时显示服务反馈，保留所选材料。四个数值配置均取正整数。队列的 `kind` 和 `request_key` 共同判重；`jobs/lease.rs` 提供领取、续租、持令牌的发布事务、成功与失败终结，供备份等领域沿用。结果获取须按各领域资格鉴权。

宿主隔离验收入口为 `tools/test-run tools/test-evidence`。用仅属于本次租约的数据库触发器在发布事务中断服务，重启后核对尝试次数、同一作业 ID 及唯一产物。

## 合并与共享开发验收

独立审查通过后，使用 `gh pr merge "$pr" --merge --match-head-commit "$verified_head"` 创建普通 merge commit。遵守分支保护，通过 PR 集成。

合并后对默认分支执行适用的主线复核。主工作区干净且处于默认分支时，以 `git pull --ff-only origin master` 同步。用上面的宿主命令部署最新默认分支提交，以 `--require` 指定本次合并 SHA。文档任务也需部署。

在共享开发环境只读核对健康、实际运行 SHA、发布目录和 Issue 的适用验收场景。回写结项时附 PR、合并 SHA、实际部署 SHA 和只读核验结果。若当前阶段尚未验收，按交付 skill 记录余项并保留任务 Worktree。

## 备份与隔离恢复

在运行配置中用 `LABTRACK_BACKUP_TIME`（24 小时制 `HH:MM`）、`LABTRACK_BACKUP_TIME_ZONE`（PostgreSQL 时区名）和 `LABTRACK_BACKUP_RETENTION_DAYS` 设置每天的执行时刻和定时归档保留天数。默认分别为 `03:00`、`Asia/Shanghai`、`30`。服务在当日时刻到达后补领当日计划；重启沿用该时段的作业 ID。每轮清理保留最新成功的定时包及全部手动包、恢复前包。宿主须提供与数据库兼容的 `pg_dump` 与 `pg_restore`。

原地回退使用独立配置 `LABTRACK_RESTORE_ADMIN_URL`，连接同一 PostgreSQL 集群的 `postgres` 维护库。该角色需要 LOGIN、CREATEDB，以及为现用库主创建候选库、重命名和删除本次交换库的权限。应用连接使用 `LABTRACK_DATABASE_URL`，须能读取全库进行转储；候选库以原库主创建并由应用角色还原。缺少维护连接时，管理员仍可创建并下载备份。备份目录保存私有归档、实例锁与切换日志，应与上传、临时产物及 Web 目录分离。首次回退将现有 `uploads` 实目录原子交换为私有 `.labtrack-uploads/<UUID>` 下的受管链接，后续回退原子更新此链接。

单独取回资料时，提前分配独立空数据库与空文件根，设置目标环境的 `LABTRACK_DATABASE_URL`、`LABTRACK_UPLOAD_DIR`，以该数据库所有者执行以下命令。工具校验包格式、清单、表和不可变文件，成功后可从目标根的 `objects/<storage_key>` 取回文件，或以独立的备份及输出目录启动该副本。失败的临时目标可由其分配者按原所有权与标记回收。

```bash
bin/labtrack-server restore-into "$archive"
```

完整验收在加载测试维护配置后运行 `tools/test-run tools/test-backups`。该入口额外租用一个独立目标库进行单项取回；原地回退、实际中断和 PDF 再生成均在测试租约内完成。源库与候选库改名在一个维护事务内执行；程序重启先按备份目录中的 `switch.json` 核验数据库 OID 和文件根标记，完成回滚或已提交切换，再开放业务请求。若宿主在建候选库和持久登记其 OID 之间中断，程序保留无法证明归属的候选库并输出其名称，运维者可从日志和库主核实后回收。
