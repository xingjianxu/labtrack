# 验收第一个里程碑的全部模块

内部 ID：`LT-24`　·　Type：Task　·　UI：仅验收　·　slug：`milestone-acceptance`　·　待取得真实 Issue 编号。

## 目标与范围

协调者在同一已部署版本完成跨域验收，发布可追溯的里程碑记录。所有场景可用才达到第一个里程碑。

规划落点：计划索引、里程碑验收记录及相关缺陷卡。目录与接口名称按已合入的架构归位。

## 依据与依赖

- 业务规则：[成员与角色](../../business.md#identity)、[名册与离组](../../business.md#people)、[学位论文](../../business.md#thesis)、[组会](../../business.md#meeting)、[任务](../../business.md#tasks)、[通知和动态](../../business.md#notifications)、[成果与项目](../../business.md#results)、[科研佐证](../../business.md#evidence)、[团队 Wiki](../../business.md#wiki)、[系统管理](../../business.md#admin)；架构：[宿主环境](../../architecture.md#runtime)、[文件与作业](../../architecture.md#files)。
- 直接前置：[按人回顾任务和组会工作](../README.md#student-activity)、[发布团队规程，修订期间维持已发表版本](../README.md#wiki-publish)、[自动备份、取回附件和整体回退实例](../README.md#backup-restore)、[邀请和批量办理成员入组](../README.md#member-onboard)。
- 开工：等待 4 张直接前置卡完成，领取前按[开发流程](../../development-workflow.md)核对远程映射和验收回写。取得真实编号后绑定 `issue-<编号>-milestone-acceptance` 和 `.worktrees/<编号>-milestone-acceptance/`。
- 交付范围见[里程碑计划](../../plans/rebuild-v1.md)。业务裁决以本卡所引规则为准，变更时同步规则、卡、Issue 与验收场景。

## 实施步骤与约束

1. 按计划内模块对照每张卡的已合入 SHA、PR 与验证记录，核实实际运行提交包含全部必要改动。
2. 用具名身份的合成数据从开户、排期、交办、离组到导出串联；在隔离库复核恢复，登记失败回归与复测。对已存在的导师备注、Wiki 页面、论文和他人佐证作业，分别通过真实的身份切换或离组入口复验权限。

文档记录本身免部署，验收对象须是包含全部运行改动的共享开发实例。真实成员数据不能混入测试报告。

## 验收条件

- 里程碑各切片卡均已合入并部署后，按计划场景逐项复核，各角色均可完成其授权范围内的工作，刷新页面、重启服务和独立恢复后关键结果依然完整。
- 若缺少任一模块、存在越权读取、部署 SHA 未包含所需变更或仅凭口头声称通过，则维持待验收状态并登记责任卡，修复后重新测试。

## 验证与交付

归档角色与样例、运行版本、隔离数据库／文件检查、PR 与测试摘要，将计划索引更新为完成并附验收记录。

按[开发流程](../../development-workflow.md)记录实际命令、运行版本、观察结果和未覆盖项；使用已经建立的本项目入口。
