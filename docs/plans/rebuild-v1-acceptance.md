# LabTrack 第一个里程碑验收记录

2026-12-02 通过[里程碑计划](rebuild-v1.md)的全模块验收。验收对象为 `https://wlab.132140.xyz:15101/` 的共享开发实例，使用宿主 PostgreSQL 的 `labtrack_rebuild_dev`。共享运行提交为 `a738c0ece3a5bea5efd3eb986669eb215994224d`，恢复演练使用该版本及专用测试库。 [备份部署验收](https://github.com/xingjianxu/labtrack/issues/40#issuecomment-7320072192) · [本次验收 #41](https://github.com/xingjianxu/labtrack/issues/41)

## 共享开发全模块复验

两个导师分别排期与评阅、交办与接手审批，两名学生分别执行与接手任务，秘书维护成果及代办佐证，管理员开户、切换身份、办理毕业和备份。所有人员及材料均为合成样例，另建外部作者和负责人档案验证候选范围。Chromium 检查页面和刷新结果，同一浏览器会话发出的 HTTP 请求核对权限、字段和附件字节。运行后停用各批合成账号，清除其凭据及会话。

| 计划场景 | 在该部署提交的实测结果 | 单卡深入验收 |
|---|---|---|
| 首位管理员、直接开户与学生补资料 | 宿主 `tools/run-dev bootstrap-admin --new` 建立合成管理员，验证设密登录。管理员按人员档案直接开户，学生设密登录并补齐必填资料。邀请入组另从页面完成首登补资料。 | 首次空库、HTTP 会话及 PG 核验见 [LT-01](https://github.com/xingjianxu/labtrack/issues/1#issuecomment-7310057175)、[LT-02](https://github.com/xingjianxu/labtrack/issues/2#issuecomment-7310610433)及[直接开户页面 LT-04](https://github.com/xingjianxu/labtrack/issues/12#issuecomment-7312553205)。 |
| 按档案邀请、批量入组与账号安全 | 页面生成指定档案邀请，学生设密登录并补资料。管理员下载 CSV 模板、预检提交、导出设密链接，设密后查看已使用状态。身份切换呈现代办横幅，导师身份访问系统审计返回 403，退出后恢复管理员身份。强制下线使两处会话返回 401，统一 HTTPS 地址的重置链接只使用一次。 | 邀请并发、旧链接作废与整批零写入见 [LT-09](https://github.com/xingjianxu/labtrack/issues/30#issuecomment-7316932588)。账号启停、自己改密及真实与有效身份审计见 [LT-10](https://github.com/xingjianxu/labtrack/issues/26#issuecomment-7315137707)。 |
| 指导关系、方向与离组交接 | 导师调整指导关系和方向，方向页刷新仍有学生，被引用方向删除返回 409；外部作者进入署名候选而不进入汇报候选。其他学生及秘书的响应裁去私密与账号信息。管理员从实际入口办理毕业，旧会话立即只读，原任务、组会及 Wiki 不可访问，Wiki 旧附件返回 404。本人保留有效署名的论文详情及学位论文定稿下载，论文材料字段与旧链接失权，导师仍可看到未结任务待办。 | 历史人员引用见 [LT-08](https://github.com/xingjianxu/labtrack/issues/25#issuecomment-7315206996)。并发离组、待审改期和题目、导师转派及恢复在组见 [LT-15](https://github.com/xingjianxu/labtrack/issues/37#issuecomment-7317433119)。 |
| 学位论文题目与定稿 | 学生提交题目，原导师收到待办。管理员更换指导导师后，原导师审批返回 403，新导师批准并归档定稿。本人下载字节与原件一致，其他学生直链返回 404。毕业后本人仍可下载该定稿。 | 待办移交、并发裁决、导师补档及秘书下载拒绝见 [LT-14](https://github.com/xingjianxu/labtrack/issues/32#issuecomment-7316547929)、[LT-15](https://github.com/xingjianxu/labtrack/issues/37#issuecomment-7317433119)。 |
| 组会排期、汇报、纪要与材料 | 导师安排已开户学生作工作汇报，学生交课件和公开问答，导师保存纪要。缺席学生可下载原课件，页面刷新可读纪要；撤下课件后原链接返回 404，重传后仍是原场次。 | 报告正文、参会与到场记录、旧链接撤权见 [LT-03](https://github.com/xingjianxu/labtrack/issues/3#issuecomment-7311169848)、[LT-05](https://github.com/xingjianxu/labtrack/issues/13#issuecomment-7312803414)、[LT-06](https://github.com/xingjianxu/labtrack/issues/14#issuecomment-7313145354)。 |
| 评分、内部备注与统计 | 默认 3 分，另一导师改为 5 分并留内部备注。缺席学生只见次数和日期，详情及统计响应没有他人评分、均分和内部备注。管理员切到该导师可读现有备注，切到学生后访问返回 403。撤下最后一份有效课件、重传后，有效次数按 1 → 0 → 1 变化，重新计入时仍是 5 分。 | 有效材料的计数边界、范围与字段见 [LT-07](https://github.com/xingjianxu/labtrack/issues/15#issuecomment-7313442170)。 |
| 任务交办、跨导师验收与通知 | 导师交办给学生，学生提交后由另一导师退回，学生再提交并由该导师验收。时间线刷新仍可见。学生完成通知全部已读，纯管理员没有收到导师广播；无关学生即使兼任秘书，读取或裁决该任务仍返回 404。 | 学生自建、并发提交与任务流转见 [LT-11](https://github.com/xingjianxu/labtrack/issues/27#issuecomment-7314964815)及[切换为学生自建 LT-10](https://github.com/xingjianxu/labtrack/issues/26#issuecomment-7315137707)。 |
| 任务日志、附件、改期与转派 | 学生写进展并上传 PDF，另一导师批准改期，原导师转派给另一学生。前任访问原任务与附件返回 404，后任取得同一日志和原文件字节。另建未结任务核对毕业后的导师待办。 | 日志修订、冻结与参考资料见 [LT-12](https://github.com/xingjianxu/labtrack/issues/31#issuecomment-7316209388)。待审改期因转派结束、后任重新申请及并发裁决见 [LT-13](https://github.com/xingjianxu/labtrack/issues/35#issuecomment-7316859869)。 |
| 按学生回顾任务和汇报 | 转派后导师在前任学生个人动态仍看到原任务日志，前任自己的动态不再出现该任务。 | 按日期筛选、打开任务状态和汇报、评分裁剪见 [LT-16](https://github.com/xingjianxu/labtrack/issues/38#issuecomment-7317607679)。 |
| 载体、论文、著作、资助项目与署名 | 导师维护期刊、会议及届次，验证重名和引用保护、学生只读及跨年份选择。第一作者用会议届次和资助项目登记论文，保存有序署名与通讯作者。第二作者可读、可下载原 PDF；撤下后项目关联消失，旧详情与直链返回 404，秘书恢复后重新可用。秘书登记多作者教材、替换封面，作者与他人可在授权页面刷新及下载新件，旧封面返回 404。项目成员去重并保留外部负责人，秘书更新合同后旧链失效、立项通知保留，参与学生仅见基本信息，无关学生无权进入。 | 审查、迁移和完整角色范围见 [LT-17](https://github.com/xingjianxu/labtrack/issues/33#issuecomment-7316379562)、[LT-18](https://github.com/xingjianxu/labtrack/issues/28#issuecomment-7315532065)、[LT-19](https://github.com/xingjianxu/labtrack/issues/36#issuecomment-7317239967)、[LT-20](https://github.com/xingjianxu/labtrack/issues/34#issuecomment-7317535327)。 |
| 个人科研佐证 | 秘书可代办成员的已发表论文、著作和主持项目，拒绝仅参与的项目。全缺时拒绝生成，部分缺件在确认后可生成限时下载的 PDF。本人和管理员直接访问秘书的作业返回 404，管理员实际切到发起者可下载相同字节。毕业后本人仍可生成自己的著作佐证，旧代办作业和他人佐证候选均拒绝访问。 | 中文目录与 12 页来源顺序、撤下成果排除、撤销角色和下载过期见 [LT-21](https://github.com/xingjianxu/labtrack/issues/39#issuecomment-7318728660)。 |
| Wiki 发布与草稿隔离 | 导师发布规程后另存修订，学生刷新仍读到旧正文及已发布附件，草稿搜索无结果、草稿新附件直链 404。管理员实际切为学生，仍只能读现行发布内容；办理毕业后页面及旧附件立即失权。 | 发布新版、旧附件失权和延迟保存回归见 [LT-22](https://github.com/xingjianxu/labtrack/issues/29#issuecomment-7315753954)。 |
| Wiki 默认浏览与独立编辑 | 目录、搜索及详情链接默认只读。维护者从页头进入独立编辑路由，刷新维持编辑，后退回浏览。普通成员和归档页无法进入编辑模式。 | 增量验收见 [#113](https://github.com/xingjianxu/labtrack/issues/113)。 |
| Wiki 直接发布与编辑器稳定性 | 导师首次发布和直接发布修订后，学生在原链接、目录及检索取得同一公开快照。发布冲突保留当前输入和已有版本。延迟保存或发布时，代码块保持原显示模式，完成后保留编辑器实例和滚动位置。 | 增量验收见 [#109](https://github.com/xingjianxu/labtrack/issues/109)。 |
| 手动备份、定时备份、独立取件及整体回退 | 管理员在共享环境创建并下载手动归档，校验清单、PostgreSQL 转储格式和归档中组会课件 SHA-256。普通成员访问备份管理或归档下载返回 403，查询备份作业返回 404。定时去重、轮换、取件和回退见下方隔离演练。 | 管理页触发、确认取消及备份恢复深入验收见 [LT-23](https://github.com/xingjianxu/labtrack/issues/40#issuecomment-7320072192)。 |

## 宿主命令、结果与运行标识

共享运行和隔离恢复均锁定同一部署提交。前两项命令接收 SHA，第三项从同一 SHA 的发布目录执行，加载宿主测试配置及中文字体路径，并通过同一端口租约重试脚本调用。复验时的协调脚本和日志位于 `/tmp/labtrack-lt08-24.z87zyKpe/`。 [本次验收 #41](https://github.com/xingjianxu/labtrack/issues/41)

```bash
sha=a738c0ece3a5bea5efd3eb986669eb215994224d
bash /tmp/labtrack-lt08-24.z87zyKpe/milestone-live.sh "$sha"
bash /tmp/labtrack-lt08-24.z87zyKpe/milestone-restore.sh "$sha"
tools/test-run python3 -B /tmp/labtrack-lt08-24.z87zyKpe/41-fresh-target.py
```

- **共享开发。** 脚本核对 `/data/labtrack/dev/current` 解析后的发布目录，再以 Node 依次运行 `onboard-shared`、`security-shared`、`directory-shared`、`tasks-shared`、`venues`、`projects-shared`、`publications`、`books-shared`、`milestone-shared` 九组 Chromium 用例。`41-shared.log` 记录退出码 0 的整轮结果。账号安全、名册、任务、项目和跨域场景的合成批次分别为 `b144207f150c6d8d`、`87f489a7e9871ddc`、`973e475a68ee77e2`、`58654bd5a5fc0874` 和 `5c775425b6976d36`。
- **正常重启。** 共享脚本持部署锁执行 `flock -w 20 /data/labtrack/dev/deploy.lock pnpm exec pcwrap process restart labtrack --address 127.0.0.1`，日志返回 `Process labtrack restarted`。`/api/health` 在首尾均返回 `status=ok` 和上述完整 SHA，结束时 `/api/version` 亦返回同一 SHA。重启后通过原会话读到 5 分、原课件字节、现行 Wiki 正文、秘书代办 PDF 的相同字节及手动归档列表中的本次记录。 [健康接口](https://wlab.132140.xyz:15101/api/health) · [版本接口](https://wlab.132140.xyz:15101/api/version)
- **复测。** 首轮 Chromium 因测试脚本把 URL 对象传给 `page.goto` 而在重置场景停止（`41-shared-harness-first.log`）。改传字符串 URL 后从头复测九组场景，使用同一部署提交。
- **隔离恢复。** `milestone-restore.sh` 在相同 SHA 的发布目录核对 `git rev-parse HEAD`，加载宿主测试配置，经端口租约重试入口运行 `tools/test-run tools/test-backups`，退出码 0。`41-isolated-restore.log` 记录主租约 `3460a88acf274971a26ea83c5116bf99`（端口 `15102`）及独立取件租约 `c6c8a873b0b54a3d8502aa4a363fbd92`（端口 `15103`）。两者各用 `labtrack_test_<运行ID>` 和 `/data/labtrack/test/<运行ID>/` 配对，演练后清理测试资源。 [恢复操作和验证命令](../development-workflow.md#备份与隔离恢复)
- **恢复副本后重新导出。** 追加测试退出码 0，`41-fresh-target.log` 记录源租约 `d6e48ed482f043f1813a4779e1aacf15`（端口 `15104`）和新库与新文件根的目标租约 `56c8eca78aeb42699bcca1157946c3a4`（端口 `15105`），结束后均已回收。

## 隔离库与文件配对演练

- **取回一项材料。** 使用独立空库和空文件目录执行 `bin/labtrack-server restore-into "$archive"`。恢复库无旧会话、不含快照后的“周一记录”，按数据库 `storage_key` 取得“周日佐证”的封面，原件字节一致。源测试库仍保留“周一记录”。
- **重新导出佐证。** 将另一份备份通过 `restore-into` 恢复到新库及新上传根，并启动副本。未登录请求返回 401，重新登录后原作业返回 404；下载的受控封面与原件逐字节一致。按同一材料选择提交新作业，取得不同作业 ID，恢复前后的 PDF 经 `pdftotext -layout` 提取的文本一致。
- **整体回退。** 在主测试租约模拟数据库交换、上传根交换、提交记录写入各阶段退出，进程按切换记录恢复。提交前的退出保留当前库数据，提交后的退出启用目标快照。正常回退复用已受管的上传根，快照后的记录消失，原附件下载字节一致，旧会话、设密／邀请／重置链接及原佐证作业失效。重新登录后对同一组选项提交新作业，重新取得有效 PDF。
- **拒绝与重试。** 无确认、快照时间不符及非管理员请求均被拒绝；截断归档返回 `BACKUP_INTEGRITY_FAILED`，移除当前文件导致恢复前备份返回 `RESTORE_PREBACKUP_FAILED`。断开维护连接并让作业租约失效，作业以 `RESTORE_INTERRUPTED` 结束且尝试次数仍为 1，现用库 OID、上传根 inode 和后续写入保留，恢复前归档只增加一次。已领取但尚未做恢复前备份的作业也不会在重启后重放。
- **定时归档。** 隔离进程在发布定时归档时中断，重启后同一时段重试并只发布一份；轮换删除过期定时归档，保留最近一份成功定时归档和手动归档。

整体回退、故障注入及并发专项均在隔离环境执行。范围外包括生产环境、历史数据迁移和组会录音录像。共享环境的回退确认取消见备份单卡，恢复连接及切换中断后的处理见开发流程。 [计划范围](rebuild-v1.md#范围边界与未就绪项) · [备份单卡验收](https://github.com/xingjianxu/labtrack/issues/40#issuecomment-7320072192) · [备份与隔离恢复](../development-workflow.md#备份与隔离恢复)

## 各任务合并与部署证据

以实际部署提交逐项检查 Git 祖先关系。下列 23 个运行卡的合并提交均包含于各自的单卡验收部署，各单卡部署均包含于本次共享运行提交。表内显示 SHA 前 12 位，单卡验收链接保留原始运行证据。LT-24 交付本记录，文档免部署。 [本次验收 #41](https://github.com/xingjianxu/labtrack/issues/41)

| 任务 | 合并 | 本卡部署验收 |
|---|---|---|
| [LT-01](../tasks/1.md) | [PR #6](https://github.com/xingjianxu/labtrack/pull/6), `53a776da4b7a` | [Issue #1](https://github.com/xingjianxu/labtrack/issues/1#issuecomment-7310057175), `53a776da4b7a` |
| [LT-02](../tasks/2.md) | [PR #8](https://github.com/xingjianxu/labtrack/pull/8), `644ff23a3325` | [Issue #2](https://github.com/xingjianxu/labtrack/issues/2#issuecomment-7310610433), `644ff23a3325` |
| [LT-03](../tasks/3.md) | [PR #10](https://github.com/xingjianxu/labtrack/pull/10), `47b83af868a1` | [Issue #3](https://github.com/xingjianxu/labtrack/issues/3#issuecomment-7311169848), `47b83af868a1` |
| [LT-04](../tasks/12.md) | [PR #17](https://github.com/xingjianxu/labtrack/pull/17), `457be488884e` | [Issue #12](https://github.com/xingjianxu/labtrack/issues/12#issuecomment-7312553205), `457be488884e` |
| [LT-05](../tasks/13.md) | [PR #19](https://github.com/xingjianxu/labtrack/pull/19), `4d4e31063b59` | [Issue #13](https://github.com/xingjianxu/labtrack/issues/13#issuecomment-7312803414), `4d4e31063b59` |
| [LT-06](../tasks/14.md) | [PR #21](https://github.com/xingjianxu/labtrack/pull/21), `668924f1c637` | [Issue #14](https://github.com/xingjianxu/labtrack/issues/14#issuecomment-7313145354), `668924f1c637` |
| [LT-07](../tasks/15.md) | [PR #23](https://github.com/xingjianxu/labtrack/pull/23), `4ab40067c837` | [Issue #15](https://github.com/xingjianxu/labtrack/issues/15#issuecomment-7313442170), `4ab40067c837` |
| [LT-08](../tasks/25.md) | [PR #50](https://github.com/xingjianxu/labtrack/pull/50), `ec9774556549` | [Issue #25](https://github.com/xingjianxu/labtrack/issues/25#issuecomment-7315206996), `ec9774556549` |
| [LT-09](../tasks/30.md) | [PR #64](https://github.com/xingjianxu/labtrack/pull/64), `fab691d3f421` | [Issue #30](https://github.com/xingjianxu/labtrack/issues/30#issuecomment-7316932588), `fab691d3f421` |
| [LT-10](../tasks/26.md) | [PR #49](https://github.com/xingjianxu/labtrack/pull/49), `1dd3b352df3e` | [Issue #26](https://github.com/xingjianxu/labtrack/issues/26#issuecomment-7315137707), `1dd3b352df3e` |
| [LT-11](../tasks/27.md) | [PR #46](https://github.com/xingjianxu/labtrack/pull/46), `429bd2e3a4cf` | [Issue #27](https://github.com/xingjianxu/labtrack/issues/27#issuecomment-7314964815), `429bd2e3a4cf` |
| [LT-12](../tasks/31.md) | [PR #56](https://github.com/xingjianxu/labtrack/pull/56), `2c051dfab24a` | [Issue #31](https://github.com/xingjianxu/labtrack/issues/31#issuecomment-7316209388), `2c051dfab24a` |
| [LT-13](../tasks/35.md) | [PR #63](https://github.com/xingjianxu/labtrack/pull/63), `bfa503a572bb` | [Issue #35](https://github.com/xingjianxu/labtrack/issues/35#issuecomment-7316859869), `bfa503a572bb` |
| [LT-14](../tasks/32.md) | [PR #61](https://github.com/xingjianxu/labtrack/pull/61), `3d9ee779856e` | [Issue #32](https://github.com/xingjianxu/labtrack/issues/32#issuecomment-7316547929), `3d9ee779856e` |
| [LT-15](../tasks/37.md) | [PR #68](https://github.com/xingjianxu/labtrack/pull/68), `5a419589c3f4` | [Issue #37](https://github.com/xingjianxu/labtrack/issues/37#issuecomment-7317433119), `5a419589c3f4` |
| [LT-16](../tasks/38.md) | [PR #70](https://github.com/xingjianxu/labtrack/pull/70), `032e404e2184` | [Issue #38](https://github.com/xingjianxu/labtrack/issues/38#issuecomment-7317607679), `032e404e2184` |
| [LT-17](../tasks/33.md) | [PR #57](https://github.com/xingjianxu/labtrack/pull/57), `6061e203371a` | [Issue #33](https://github.com/xingjianxu/labtrack/issues/33#issuecomment-7316379562), `6061e203371a` |
| [LT-18](../tasks/28.md) | [PR #52](https://github.com/xingjianxu/labtrack/pull/52), `f6831add32c1` | [Issue #28](https://github.com/xingjianxu/labtrack/issues/28#issuecomment-7315532065), `f6831add32c1` |
| [LT-19](../tasks/36.md) | [PR #67](https://github.com/xingjianxu/labtrack/pull/67), `a91c12fc69f7` | [Issue #36](https://github.com/xingjianxu/labtrack/issues/36#issuecomment-7317239967), `a91c12fc69f7` |
| [LT-20](../tasks/34.md) | [PR #69](https://github.com/xingjianxu/labtrack/pull/69), `3729fb49c241` | [Issue #34](https://github.com/xingjianxu/labtrack/issues/34#issuecomment-7317535327), `3729fb49c241` |
| [LT-21](../tasks/39.md) | [PR #72](https://github.com/xingjianxu/labtrack/pull/72), `02c7188d3c49` | [Issue #39](https://github.com/xingjianxu/labtrack/issues/39#issuecomment-7318728660), `02c7188d3c49` |
| [LT-22](../tasks/29.md) | [PR #54](https://github.com/xingjianxu/labtrack/pull/54), `08913e25f86c` | [Issue #29](https://github.com/xingjianxu/labtrack/issues/29#issuecomment-7315753954), `08913e25f86c` |
| [LT-23](../tasks/40.md) | [PR #74](https://github.com/xingjianxu/labtrack/pull/74), `a738c0ece3a5` | [Issue #40](https://github.com/xingjianxu/labtrack/issues/40#issuecomment-7320072192), `a738c0ece3a5` |
