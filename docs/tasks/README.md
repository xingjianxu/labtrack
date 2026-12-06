# 实施任务索引

**里程碑进度：已验收 24 / 24 张任务卡。** 各卡合并和部署、共享开发全模块复验及隔离恢复的证据汇总见[里程碑验收记录](../plans/rebuild-v1-acceptance.md)。每个批次的交付目标见[里程碑计划](../plans/rebuild-v1.md)。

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
| `LT-08` | <a id="member-directory"></a>[维护成员、指导关系与研究方向](25.md) | Feature | 开发 |
| `LT-09` | <a id="member-onboard"></a>[邀请和批量办理成员入组](30.md) | Feature | 开发 |
| `LT-10` | <a id="account-security"></a>[撤销会话、找回密码及审计身份切换](26.md) | Feature | 开发 |
| `LT-11` | <a id="task-workflow"></a>[交办任务、提交验收并接收通知](27.md) | Feature | 开发 |
| `LT-12` | <a id="task-materials"></a>[记录任务进展并交付学生和导师附件](31.md) | Feature | 开发 |
| `LT-13` | <a id="task-handoff"></a>[审批改期并完整转派未结任务](35.md) | Feature | 开发 |
| `LT-14` | <a id="thesis-record"></a>[审批学位论文题目并归档定稿](32.md) | Feature | 开发 |
| `LT-15` | <a id="member-exit"></a>[离组立即只读并交接未结事项](37.md) | Feature | 开发 |
| `LT-16` | <a id="student-activity"></a>[按人回顾任务和组会工作](38.md) | Feature | 开发 |

## 成果台账与佐证

| 内部 ID | 任务卡 | Type | UI |
|---|---|---|---|
| `LT-17` | <a id="project-register"></a>[维护项目成员、材料与项目查阅权限](33.md) | Feature | 开发 |
| #171 | <a id="project-datalist"></a>[项目台账采用 mtone DataList 工具栏与分页](171.md) | Feature | 开发 |
| `LT-18` | <a id="venue-catalog"></a>[维护论文可复用的期刊、会议与届次](28.md) | Feature | 开发 |
| #166 | <a id="venue-publications-tabs"></a>[将发表载体页改为发表刊物并采用 PageLayout 标签页与 DataList](166.md) | Feature | 开发 |
| `LT-19` | <a id="publication-register"></a>[从署名草稿登记论文并撤下重复成果](36.md) | Feature | 开发 |
| #158 | <a id="publication-datalist"></a>[论文台账采用 mtone DataList 工具栏与分页](158.md) | Feature | 开发 |
| #160 | <a id="publication-byline"></a>[论文台账第二行展示刊物简称并标记通讯作者](160.md) | Feature | 开发 |
| #164 | <a id="publication-inline-list"></a>[论文台账用 InlineList 展示作者、刊物与发表时间](164.md) | Feature | 开发 |
| #168 | <a id="publication-metadata"></a>[论文台账简化发表年月并恢复刊物正常字形](168.md) | Bug | 开发 |
| #170 | <a id="uppercase-venues"></a>[论文台账统一以大写显示刊物名](170.md) | Feature | 开发 |
| `LT-20` | <a id="book-register"></a>[归集著作教材及有序署名](34.md) | Feature | 开发 |
| `LT-21` | <a id="evidence-output"></a>[成员或秘书核缺后导出个人科研佐证](39.md) | Feature | 开发 |

## 团队知识与恢复

| 内部 ID | 任务卡 | Type | UI |
|---|---|---|---|
| `LT-22` | <a id="wiki-publish"></a>[发布团队规程，修订期间维持已发表版本](29.md) | Feature | 开发 |
| `LT-23` | <a id="backup-restore"></a>[自动备份、取回附件和整体回退实例](40.md) | Feature | 开发 |

## 全模块验收

| 内部 ID | 任务卡 | Type | UI |
|---|---|---|---|
| `LT-24` | <a id="milestone-acceptance"></a>[验收第一个里程碑的全部模块](41.md) | Task | 仅验收 |

## 旧版数据迁入

| Issue | 任务卡 | Type | UI |
| --- | --- | --- | --- |
| #76 | <a id="legacy-import"></a>[迁入旧版业务数据并支持首次登录改密](76.md) | Task | 开发 |

## 后续工作

| Issue | 任务卡 | Type | UI |
| --- | --- | --- | --- |
| #78 | <a id="confirm-new-password"></a>[修改密码时要求确认新密码](78.md) | Bug | 开发 |
| #79 | <a id="automatic-delivery"></a>[默认自动交付并清理历史开发版本](79.md) | Task | 无 |
| #82 | <a id="admin-layout"></a>[将 Web 外层布局迁移到 mtone AdminLayout](82.md) | Task | 开发 |
| #84 | <a id="header-breadcrumbs"></a>[升级 mtone 并统一全局顶栏面包屑](84.md) | Feature | 开发 |
| #86 | <a id="sidebar-nav-layout"></a>[优化 Web 左侧导航分组与折叠布局并收拢账号和系统管理至顶栏菜单](86.md) | Feature | 开发 |
| #88 | <a id="people-breadcrumb-icon"></a>[成员名册面包屑显示与侧栏一致的图标](88.md) | Bug | 开发 |
| #90 | <a id="breadcrumb-icon-alignment"></a>[对齐顶栏成员名册面包屑的图标与文字](90.md) | Bug | 开发 |
| #93 | <a id="sidebar-runtime-version"></a>[在 AdminLayout 侧栏用版本号颜色显示服务状态](93.md) | Feature | 开发 |
| #95 | <a id="mtone-breadcrumb-icons"></a>[升级 mtone 并统一侧栏与面包屑图标](95.md) | Task | 开发 |
| #97 | <a id="mtone-301"></a>[升级 mtone 至 3.0.1 并验证兼容性](97.md) | Task | 仅验收 |
| #99 | <a id="web-file-routes"></a>[按业务模块迁移 Web 文件路由与页面入口](99.md) | Task | 开发 |
| #101 | <a id="web-route-guide"></a>[补齐 Web 文件路由的日常开发与验证文档](101.md) | Task | 无 |
| #103 | <a id="wiki-splitter-layout"></a>[团队 Wiki 采用无内边距 SplitterLayout 左右分栏（左目录树、右页面）](103.md) | Feature | 开发 |
| #105 | <a id="blockeditor-113"></a>[升级 mtone-blockeditor 至 1.1.3 并验证编辑器兼容性](105.md) | Task | 开发 |
| #107 | <a id="wiki-header-actions"></a>[升级 mtone 并将 Wiki 页面操作移至顶栏](107.md) | Feature | 开发 |
| #109 | <a id="wiki-direct-publish"></a>[Wiki 支持直接发布并修复保存与发布闪烁](109.md) | Bug | 开发 |
| #111 | <a id="wiki-breadcrumb-titles"></a>[团队 Wiki 面包屑逐级显示页面标题](111.md) | Bug | 开发 |
| #112 | <a id="wiki-header-status"></a>[在团队 Wiki 顶栏操作区显示页面状态](112.md) | Feature | 开发 |
| #113 | <a id="wiki-browse-edit"></a>[团队 Wiki 默认浏览并通过页头进入编辑](113.md) | Feature | 开发 |
| #117 | <a id="wiki-exit-edit"></a>[为团队 Wiki 编辑页添加退出图标按钮](117.md) | Feature | 开发 |
| #119 | <a id="wiki-tree-hover-icons"></a>[升级 mtone 依赖并启用 Wiki 目录树悬停展开图标](119.md) | Feature | 开发 |
| #121 | <a id="npm-latest"></a>[更新 npm 工作区依赖至最新版](121.md) | Task | 仅验收 |
| #123 | <a id="wiki-draft-sidebar"></a>[调整 Wiki 侧边栏和顶栏的草稿状态标记](123.md) | Feature | 开发 |
| #125 | <a id="wiki-sidebar-controls"></a>[调整团队 Wiki 目录侧栏的搜索框与归档筛选布局](125.md) | Feature | 开发 |
| #127 | <a id="wiki-header-ghost"></a>[统一团队 Wiki 顶栏按钮的 Ghost 样式](127.md) | Task | 开发 |
| #128 | <a id="roster-data-table"></a>[用 mtone DataTable 重构成员名册，支持分页与筛选工具栏](128.md) | Feature | 开发 |
| #129 | <a id="wiki-archive-layout"></a>[修复团队 Wiki 切换归档筛选时的目录侧栏跳动](129.md) | Bug | 开发 |
| #133 | <a id="blockeditor-121"></a>[升级 mtone-blockeditor 至 1.2.1](133.md) | Task | 仅验收 |
| #135 | <a id="mtone-reset"></a>[升级 mtone 至 3.4.0 并启用全局 reset](135.md) | Task | 开发 |
| #137 | <a id="mtone-font"></a>[升级 mtone 至 3.5.0，统一 Wiki 操作按钮字体](137.md) | Bug | 开发 |
| #139 | <a id="mtone-scroll-layout"></a>[升级 mtone 至 3.6.0 并迁移 Wiki 目录与管理侧栏页脚](139.md) | Task | 开发 |
| #141 | <a id="wiki-main-padding"></a>[将团队 Wiki 正文顶部内边距与 mtone 主题同步](141.md) | Task | 开发 |
| #144 | <a id="dependency-upgrade"></a>[升级 npm 与 Rust 依赖至最新版并适配](144.md) | Task | 仅验收 |
| #146 | <a id="roster-page-size"></a>[成员名册默认每页显示 10 条](146.md) | Task | 开发 |
| #148 | <a id="student-roster"></a>[将团队名册拆分为学生名册，并将成员名册移入管理员系统管理侧栏](148.md) | Feature | 开发 |
| #150 | <a id="student-roster-live-filter"></a>[学生名册工具栏支持实时搜索过滤并取消显示列控制](150.md) | Feature | 开发 |
| #152 | <a id="mtone-410"></a>[升级 mtone 至 4.1.0 并验证兼容性](152.md) | Task | 仅验收 |
| #154 | <a id="student-advisor-select"></a>[学生名册的导师筛选使用普通下拉选择](154.md) | Task | 开发 |
| #156 | <a id="student-filter-clear"></a>[简化学生名册的导师名称并验证筛选清除](156.md) | Task | 开发 |
| #162 | <a id="mtone-430"></a>[升级 mtone 至 4.3.0 并验证兼容性](162.md) | Task | 仅验收 |
