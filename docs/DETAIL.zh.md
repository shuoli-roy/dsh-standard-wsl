# WSL 原生标准模式 — 2.4.0

作者：shuoli-roy · 仓库：https://github.com/shuoli-roy/dsh-standard-wsl

Standard mode (WSL native) 是面向 Windows 上 DSH（配合 WSL2）的可选 `standard-wsl` agent preset。面向模型的 Bash、文件、搜索、Python 和 Node 在 Linux 内执行；Windows 保留界面、模型连接、凭据、会话和手动终端。不提供回退到 Windows 工具，插件也不附带凭据、发行版镜像或运行时。

## 安装

1. 打开左侧 **Plugins → Add plugin**。
2. 推荐安装固定到完整 40 位提交的 Git 地址：
   `git+https://github.com/shuoli-roy/dsh-standard-wsl.git#<完整40位提交>`
   仓库各 Release 页面会提供带实际完整提交 SHA 的地址。
3. 也可以从 **Releases** 下载 `.tgz`，通过同一入口安装。Git 安装的副本可在插件页一键更新；`.tgz` 和 Release 副本需要手动更新。

需要 Windows、WSL2 和已安装的 Linux 发行版（默认用户非 root）。安装后请新建会话并显式选择 **Standard mode (WSL native)**；本插件不会全局选中它，也不会修改标准 Windows preset。可在工作区选择器中通过 `\\wsl.localhost\<distro>\<Linux 路径>` 选择现有 Linux 工作区。Windows 项目仍可通过 `/mnt/<drive>/...` 使用，但会收到 drvfs/9p 警告且性能较低；推荐 ext4。

移除旧的 `dsh-standard-wsl-roy`（2.3.1）之前，请结束活动工作并备份 profile 和旧安装包。不要同时挂载两个包。row id、preset id `standard-wsl` 和配置键保持不变，但模块名已从 `dsh-standard-wsl-roy/...` 改为 `dsh-standard-wsl/...`。仍写着旧模块路径的 profile 覆盖项只需更新 `name:` 前缀；按 row id 编写的覆盖项继续有效。对手工修改过的 profile patch，这不是经过验证的自动迁移。

## 设置与策略

在左侧打开 **Plugins → Standard mode (WSL native)**，进入其 Settings 页。插件页提供 **WSL 策略设置** 和更新面板。策略编辑器编辑 `wsl-policy-settings` 行：

- **defaultMode**：`workspace-write`（默认）、`read-only`、`danger-full-access`，或“使用预设默认值（未设置）”。它的优先级最低：单次调用经批准提权高于会话显式选择的 `sandbox/mode`，后者又高于 `defaultMode`。
- **windowsWritableRoots**：额外可写目录，每行一个绝对路径，例如已审查的 Windows profile `node_modules` 目录或 Linux `/home/...` 目录。留空表示没有额外目录。路径会在发行版内校验；符号链接别名、缺失路径、格式错误以及受保护的系统或临时根目录会被拒绝。工作区、`/tmp` 和已授权根目录之外的写入会被拒绝，不会以更宽权限重试。

Settings 页显示当前生效值，以及它来自用户覆盖还是预设默认；还会报告只读部署、写入被拒和版本冲突。会话若显式选择 `danger-full-access`，则不受隔离，预设也不会收窄它，启动报告只会警告。当行内字段未设置时，启动环境变量 `DSH_WSL_DEFAULT_MODE` 和 `DSH_WSL_WRITABLE_ROOTS` 可作为回退。直接编辑 profile patch 会替换整个 config 对象，若走该途径请保留两个字段。

## 功能与边界

- Bash、文件工具、WSL 原生搜索、Python、Node 和依赖探测在所选 WSL2 发行版内执行。Bash 使用标准 `dsh-tool-bash` 并走 WSL shell 接口；搜索保持 WSL 原生实现，因为标准搜索行会启动 Windows 的 `rg.exe`。
- Windows 保留界面、模型连接、凭据、会话和 **手动图形终端**。侧栏终端仍是 Windows 自带终端；如需交互式 Linux shell，请自行运行 `wsl.exe`。`document_render`、`document_convert` 和 `document_recalculate` 有意不可用，因为宿主 Office 工具运行 Windows LibreOffice；`load_workspace_dependencies` 会返回发行版内的 Python 与 Office 包。
- 命令：`/wsl-environment` 报告启动环境，`/wsl-path <path>` 转换 Linux 与 Windows/UNC 写法，`/wsl-doctor` 提供只读诊断；`--probe` 是显式的一次性写入测试，会清理临时文件并报告失败。工具链由用户手动安装：插件从不运行 sudo、安装系统包或下载运行时。隔离模式下缺少 `bubblewrap` 会 fail closed。
- 安全：不会静默改写已选目录；`cd` 后原工作区仍是权限根；文件写入保留 realpath、版本和原子发布检查；受隔离的 Bash 会屏蔽 Windows 互操作。不会修改无关的宿主服务、模型路由或凭据。
- 文件链接预览：WSL 会话中的 Linux 路径可通过 DSH UI Enhancement 的 **WSL 文件链接** 开关在 Windows 上打开（仅 Windows Desktop，默认开启，默认 Ubuntu）。它只改变 WSL 会话中的文件链接预览/打开，不是安全沙箱；旧的失败预览标签需重新点击。

## 更新

插件页会读取本仓库的 GitHub 标签，显示当前版本和最新发布；点击 **重新检查** 刷新。存在较新发布且 DSH 确认当前副本来自预期 Git 仓库时，会出现 **更新到 vX** 按钮。DSH 原生插件管理器会短暂停用插件、移除旧副本、安装固定到该提交的 Git 源，并在安装失败时恢复旧版本。替换包可能需要完整重启 DSH；请按管理器提示操作。新会话会使用新的 preset 版本，而仍在内存中的现有会话在重启前保留旧版本。

检查结果会缓存约一小时。网络或 GitHub API 速率限制错误会显示在面板中，不影响 WSL 宿主行或策略设置。`.tgz` 和 Release 副本请从 **Releases** 下载新包，并通过 DSH 插件管理器替换。不要手改 profile、手动删除模块，也不要仅凭保存的包版本推断成功；升级后请在新会话中运行 `/wsl-environment` 和 `/wsl-doctor`，确认策略符合预期。

## 署名

作者：shuoli-roy。WSL Standard preset、WSL 原生 provider 和本文档由作者维护。DSH 及其客户端/宿主包归各自上游项目所有，并遵循其许可证。更新状态分类与版本比较思路改编自 DS Harness Remote 0.7.0（MIT，Copyright (c) liguobao）；移除、安装和恢复步骤委托给 DSH 插件管理器。
