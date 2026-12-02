# LabTrack 开发准则

从[计划索引](docs/plans/README.md)找到当前计划，再从[任务索引](docs/tasks/README.md)进入可领取的卡。在独立会话中先读卡上引用的[业务规则](docs/business.md)和[架构](docs/architecture.md)，按[开发流程](docs/development-workflow.md)核对远程状态与直接前置。

## 界面

Avoid unnecessary secondary labels and descriptions. Let the layout do the explaining.

使用 React 与 `@bixlab/mtone` 构建任务界面，在确需编辑结构化正文的位置使用 `@bixlab/mtone-blockeditor`。尽量不要在本仓库自建通用类型的 UI 组件；若确实缺少所需通用组件或通用能力，应先向 [mtone 仓库](https://github.com/xingjianxu/mtone/issues) 提 GitHub Issue 由组件库侧补齐，本仓库仅聚焦业务编排与页面组装。保留完成操作所需的字段名、错误、权限反馈和状态变化提示。按角色的实际工作组织导航和表单。

## 开工与交付

每项实施工作对应一个真实 GitHub Issue、一张卡和独立 Worktree。[业务规则](docs/business.md)定义角色、数据和验收口径，[架构](docs/architecture.md)定义契约、依赖和运行环境，[开发流程](docs/development-workflow.md)定义领取、署名、验证和交付步骤。构建、测试和部署入口随本仓库交付，凭据由目标环境提供。

维护者已向本仓库的所有实施会话和 Agent 授权自动交付。任务通过验证后直接提交、推送、创建 PR、完成独立审查、合并、部署共享开发环境并核验。问题解决后回写并关闭 Issue，再清理本任务的 Worktree。上述步骤无需逐项询问。若本次任务明确要求停在某一步，遵从本次要求。

在宿主机直接构建和测试。部署目标仅为共享开发环境。部署成功后，发布目录只保留当前版本，旧发布产物由部署脚本清理。数据库、上传和业务备份按各自规则维护。项目内使用通用工具和脚本，不引入容器、NixOS 配置或 flake 部署。涉及业务规则的修改须同时更新权威规则、受影响的卡与验收场景。

禁止向共享开发数据库写入测试或演示数据。需要写入数据的开发验证统一使用 `tools/test-run` 分配的隔离测试库与测试实例。共享开发环境的验证限于只读检查。
