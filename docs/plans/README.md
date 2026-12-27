# 计划索引

| 计划 | 状态 | 任务记录 |
|---|---|---|
| [数据完整性、性能与 Web 体验](#review-2026) | [联合验收记录](https://github.com/xingjianxu/labtrack/issues/328) | [#322 至 #328](#review-2026) |
| [课题组管理系统重建](rebuild-v1.md) | 已完成 · [里程碑验收记录](rebuild-v1-acceptance.md) | [历史任务索引](../tasks/README.md) |
| [旧版数据迁入](legacy-import.md) | [Issue #76](https://github.com/xingjianxu/labtrack/issues/76) | [迁入任务卡](../tasks/76.md) |
| [科研过程管理](#research-management) | 已完成 · [里程碑验收记录](https://github.com/xingjianxu/labtrack/issues/289) | [#289](https://github.com/xingjianxu/labtrack/issues/289) 空库与全流程验收 |

跨模块计划在本表登记并链接对应 Issue。完成后附里程碑验收记录或合并提交。单项功能或修复从 [GitHub Issues](https://github.com/xingjianxu/labtrack/issues) 进入，任务规格以 Issue 正文为准。当前业务口径维护在[业务规则](../business.md)。

<a id="review-2026"></a>
## 数据完整性、性能与 Web 体验

在同一候选版本串联编辑冲突与资料保护、导师工作台到交接申请、日志与周报任务关联、台账筛选与署名、通知到审批、跨版本页面恢复。各卡独立实施，公共契约及跨域回归在 [#328](https://github.com/xingjianxu/labtrack/issues/328) 汇总。

| 任务 | Issue | 直接前置 |
|---|---|---|
| 组会删除与文件变更保护已保存内容，支持录入北京时间 | [#322](https://github.com/xingjianxu/labtrack/issues/322) | 无 |
| 提升导师工作台与科研档案的查询、提醒及移动端体验 | [#323](https://github.com/xingjianxu/labtrack/issues/323) | 无 |
| 纪要、汇报、周报与 Wiki 留住未保存的编辑 | [#324](https://github.com/xingjianxu/labtrack/issues/324) | 无 |
| 按需读取任务和日志关联，定位具体交接申请 | [#325](https://github.com/xingjianxu/labtrack/issues/325) | 无 |
| 成果台账在数据库分页并准确区分同名成员 | [#326](https://github.com/xingjianxu/labtrack/issues/326) | 无 |
| 按路由加载前端，独立处理会话、诊断和访问反馈 | [#327](https://github.com/xingjianxu/labtrack/issues/327) | 无 |
| 周报交办可安全重试，通知与关联任务按需加载并集成评审改进 | [#328](https://github.com/xingjianxu/labtrack/issues/328) | 无 |

<a id="research-management"></a>
## 科研过程管理

| 任务 | Issue | 直接前置 |
|---|---|---|
| 全组名册总览与隔离测试入口 | [#270](https://github.com/xingjianxu/labtrack/issues/270) | 无 |
| 主课题与提议 | [#271](https://github.com/xingjianxu/labtrack/issues/271) | [#270](https://github.com/xingjianxu/labtrack/issues/270) |
| 任务确认与按期交付 | [#272](https://github.com/xingjianxu/labtrack/issues/272) | [#270](https://github.com/xingjianxu/labtrack/issues/270) |
| 科研档案历史 | [#273](https://github.com/xingjianxu/labtrack/issues/273) | [#270](https://github.com/xingjianxu/labtrack/issues/270) |
| 独立任务与课题归属 | [#274](https://github.com/xingjianxu/labtrack/issues/274) | [#271](https://github.com/xingjianxu/labtrack/issues/271)、[#272](https://github.com/xingjianxu/labtrack/issues/272) |
| 周计划与跨周延续 | [#275](https://github.com/xingjianxu/labtrack/issues/275) | [#272](https://github.com/xingjianxu/labtrack/issues/272) |
| 实验日志关联 | [#276](https://github.com/xingjianxu/labtrack/issues/276) | [#272](https://github.com/xingjianxu/labtrack/issues/272) |
| 成员共享与撤权 | [#277](https://github.com/xingjianxu/labtrack/issues/277) | [#273](https://github.com/xingjianxu/labtrack/issues/273)、[#274](https://github.com/xingjianxu/labtrack/issues/274)、[#275](https://github.com/xingjianxu/labtrack/issues/275)、[#276](https://github.com/xingjianxu/labtrack/issues/276) |
| 求助与指导 | [#278](https://github.com/xingjianxu/labtrack/issues/278) | [#276](https://github.com/xingjianxu/labtrack/issues/276) |
| 转入协作课题确认 | [#279](https://github.com/xingjianxu/labtrack/issues/279) | [#277](https://github.com/xingjianxu/labtrack/issues/277)、[#278](https://github.com/xingjianxu/labtrack/issues/278) |
| 周报与历史快照 | [#280](https://github.com/xingjianxu/labtrack/issues/280) | [#275](https://github.com/xingjianxu/labtrack/issues/275)、[#277](https://github.com/xingjianxu/labtrack/issues/277)、[#278](https://github.com/xingjianxu/labtrack/issues/278) |
| 任务处置 | [#281](https://github.com/xingjianxu/labtrack/issues/281) | [#275](https://github.com/xingjianxu/labtrack/issues/275)、[#279](https://github.com/xingjianxu/labtrack/issues/279) |
| 阅报与纠正 | [#282](https://github.com/xingjianxu/labtrack/issues/282) | [#280](https://github.com/xingjianxu/labtrack/issues/280) |
| 课题关联成果 | [#283](https://github.com/xingjianxu/labtrack/issues/283) | [#279](https://github.com/xingjianxu/labtrack/issues/279) |
| 两周提醒 | [#284](https://github.com/xingjianxu/labtrack/issues/284) | [#282](https://github.com/xingjianxu/labtrack/issues/282) |
| 会前回顾 | [#285](https://github.com/xingjianxu/labtrack/issues/285) | [#273](https://github.com/xingjianxu/labtrack/issues/273)、[#282](https://github.com/xingjianxu/labtrack/issues/282) |
| 工作台待办与提醒 | [#286](https://github.com/xingjianxu/labtrack/issues/286) | [#273](https://github.com/xingjianxu/labtrack/issues/273)、[#281](https://github.com/xingjianxu/labtrack/issues/281)、[#284](https://github.com/xingjianxu/labtrack/issues/284) |
| 组会决定与跟进 | [#287](https://github.com/xingjianxu/labtrack/issues/287) | [#279](https://github.com/xingjianxu/labtrack/issues/279)、[#281](https://github.com/xingjianxu/labtrack/issues/281)、[#285](https://github.com/xingjianxu/labtrack/issues/285) |
| 我的科研与跨模块联查 | [#288](https://github.com/xingjianxu/labtrack/issues/288) | [#283](https://github.com/xingjianxu/labtrack/issues/283)、[#286](https://github.com/xingjianxu/labtrack/issues/286)、[#287](https://github.com/xingjianxu/labtrack/issues/287) |
| 空库与全流程验收 | [#289](https://github.com/xingjianxu/labtrack/issues/289) | [#288](https://github.com/xingjianxu/labtrack/issues/288)、[#309](https://github.com/xingjianxu/labtrack/issues/309) |
| 交办时可选执行人参与的协作课题 | [#309](https://github.com/xingjianxu/labtrack/issues/309) | [#288](https://github.com/xingjianxu/labtrack/issues/288) |
| 下线私密指导与任务讨论 | [#312](https://github.com/xingjianxu/labtrack/issues/312) | [#289](https://github.com/xingjianxu/labtrack/issues/289) |
