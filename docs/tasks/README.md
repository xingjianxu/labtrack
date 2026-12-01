# 实施任务索引

**里程碑进度：已验收 7 / 24 张任务卡。** 非 UI 基础批次与开户及首次组会演示批次均已完成共享开发验收。参见[运行基础 #1](https://github.com/xingjianxu/labtrack/issues/1#issuecomment-7310057175)、[身份服务 #2](https://github.com/xingjianxu/labtrack/issues/2#issuecomment-7310610433)、[受控文件 #3](https://github.com/xingjianxu/labtrack/issues/3#issuecomment-7311169848)、[开户与首登 #12](https://github.com/xingjianxu/labtrack/issues/12#issuecomment-7312553205)、[组会排期 #13](https://github.com/xingjianxu/labtrack/issues/13#issuecomment-7312803414)、[汇报与纪要 #14](https://github.com/xingjianxu/labtrack/issues/14#issuecomment-7313145354)和[评价与统计 #15](https://github.com/xingjianxu/labtrack/issues/15#issuecomment-7313442170)。 协调者在批次复核时根据各卡的验收记录更新此处汇总。每个批次的交付目标见[里程碑计划](../plans/rebuild-v1.md)。

内部 ID 仅供个人引用。取得正式编号、移动卡片或调整顺序时沿用原 ID。领取、依赖、分支、Worktree、提交与 PR 均使用正式的 GitHub Issue 编号。

取号后，从表中打开任务卡即可进入对应的 [GitHub Issue](https://github.com/xingjianxu/labtrack/issues)，查看领取、合并和开发部署验收记录。取号时更新卡片链接并保留英文锚点，详见[开发流程](../development-workflow.md)。

按表从上到下优先领取前置已就绪的任务。前三张卡可通过宿主命令、HTTP 和数据库独立验收。随后优先交付开户与首次组会演示的界面。UI 栏的“开发”表示本卡交付页面或组件，“仅验收”表示使用已交付的界面完成跨模块复核。

每卡链接到本库的[业务规则](../business.md)和[架构](../architecture.md)。卡内“直接前置”为任务依赖的权威位置，取号后映射到 GitHub 原生 blocked-by。首卡须先满足[外部启动条件](../development-workflow.md#bootstrap)，后续卡须等直接前置合入并完成适用的部署验证。同批次中前置已满足且写入互不冲突的卡可并行。

## 非 UI 基础

| 内部 ID | 任务卡 | Type | UI |
|---|---|---|---|
| `LT-01` | <a id="host-runtime"></a>[宿主机上部署和验证新版开发实例](1.md) | Task | 无 |
| `LT-02` | <a id="identity-service"></a>[建立开户、会话与成员权限接口](2.md) | Task | 无 |
| `LT-03` | <a id="managed-files"></a>[按业务归属上传并取回受保护的文件](3.md) | Task | 无 |

## 开户与首次组会演示

| 内部 ID | 任务卡 | Type | UI |
|---|---|---|---|
| `LT-04` | <a id="member-access"></a>[管理员建档开户，学生补齐资料后进入系统](12.md) | Feature | 开发 |
| `LT-05` | <a id="meeting-schedule"></a>[导师排组会并安排在读学生汇报](13.md) | Feature | 开发 |
| `LT-06` | <a id="meeting-report"></a>[学生提交汇报课件，成员查阅问答与纪要](14.md) | Feature | 开发 |
| `LT-07` | <a id="meeting-review"></a>[导师评价汇报并按角色查看统计](15.md) | Feature | 开发 |

## 成员、任务与培养

| 内部 ID | 任务卡 | Type | UI |
|---|---|---|---|
| `LT-08` | <a id="member-directory"></a>[维护成员、指导关系与研究方向](pending/member-directory.md) | Feature | 开发 |
| `LT-09` | <a id="member-onboard"></a>[邀请和批量办理成员入组](pending/member-onboard.md) | Feature | 开发 |
| `LT-10` | <a id="account-security"></a>[撤销会话、找回密码及审计身份切换](pending/account-security.md) | Feature | 开发 |
| `LT-11` | <a id="task-workflow"></a>[交办任务、提交验收并接收通知](pending/task-workflow.md) | Feature | 开发 |
| `LT-12` | <a id="task-materials"></a>[记录任务进展并交付学生和导师附件](pending/task-materials.md) | Feature | 开发 |
| `LT-13` | <a id="task-handoff"></a>[审批改期并完整转派未结任务](pending/task-handoff.md) | Feature | 开发 |
| `LT-14` | <a id="thesis-record"></a>[审批学位论文题目并归档定稿](pending/thesis-record.md) | Feature | 开发 |
| `LT-15` | <a id="member-exit"></a>[离组立即只读并交接未结事项](pending/member-exit.md) | Feature | 开发 |
| `LT-16` | <a id="student-activity"></a>[按人回顾任务和组会工作](pending/student-activity.md) | Feature | 开发 |

## 成果台账与佐证

| 内部 ID | 任务卡 | Type | UI |
|---|---|---|---|
| `LT-17` | <a id="project-register"></a>[维护项目成员、材料与项目查阅权限](pending/project-register.md) | Feature | 开发 |
| `LT-18` | <a id="venue-catalog"></a>[维护论文可复用的期刊、会议与届次](pending/venue-catalog.md) | Feature | 开发 |
| `LT-19` | <a id="publication-register"></a>[从署名草稿登记论文并撤下重复成果](pending/publication-register.md) | Feature | 开发 |
| `LT-20` | <a id="book-register"></a>[归集著作教材及有序署名](pending/book-register.md) | Feature | 开发 |
| `LT-21` | <a id="evidence-output"></a>[成员或秘书核缺后导出个人科研佐证](pending/evidence-output.md) | Feature | 开发 |

## 团队知识与恢复

| 内部 ID | 任务卡 | Type | UI |
|---|---|---|---|
| `LT-22` | <a id="wiki-publish"></a>[发布团队规程，修订期间维持已发表版本](pending/wiki-publish.md) | Feature | 开发 |
| `LT-23` | <a id="backup-restore"></a>[自动备份、取回附件和整体回退实例](pending/backup-restore.md) | Feature | 开发 |

## 全模块验收

| 内部 ID | 任务卡 | Type | UI |
|---|---|---|---|
| `LT-24` | <a id="milestone-acceptance"></a>[验收第一个里程碑的全部模块](pending/milestone-acceptance.md) | Task | 仅验收 |
