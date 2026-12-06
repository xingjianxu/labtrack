# LabTrack 开发准则

新任务从 [GitHub Issues](https://github.com/xingjianxu/labtrack/issues) 或[计划索引](docs/plans/README.md)中的 Issue 链接进入，以 Issue 正文为任务卡。按 [github-issue-delivery](.agents/skills/github-issue-delivery/SKILL.md) 建单、领取、实施、验证和交付，按 [git-commit](.agents/skills/git-commit/SKILL.md) 编写提交消息。

## 界面

Avoid unnecessary secondary labels and descriptions. Let the layout do the explaining.

使用 React 与 `@bixlab/mtone` 构建任务界面，在确需编辑结构化正文的位置使用 `@bixlab/mtone-blockeditor`。尽量不要在本仓库自建通用类型的 UI 组件；若确实缺少所需通用组件或通用能力，应先向 [mtone 仓库](https://github.com/xingjianxu/mtone/issues) 提 GitHub Issue 由组件库侧补齐，本仓库仅聚焦业务编排与页面组装。保留完成操作所需的字段名、错误、权限反馈和状态变化提示。按角色的实际工作组织导航和表单。

## 开工与交付

开工前阅读 Issue 引用的[业务规则](docs/business.md)和[架构](docs/architecture.md)。业务规则变更时同步更新 Issue 正文和受影响的验收场景。项目专用的分支、合并、宿主测试和部署入口见[开发与交付约定](docs/development-workflow.md)。

维护者已授权本仓库实施会话按 skill 自动完成建单、提交、推送、PR、独立审查、合并、共享开发部署验收、Issue 结项和任务 Worktree 清理。按本次委托指定的停止点执行。

在宿主机直接构建和测试，使用通用工具和脚本，不引入容器、NixOS 配置或 flake 部署。构建、测试和部署入口随仓库交付，凭据由目标环境提供。

禁止向共享开发数据库写入测试或演示数据。需要写入数据的开发验证统一使用 `tools/test-run` 分配的隔离测试库与测试实例。共享开发环境的验证限于只读检查。
