# WSL 原生标准模式 · 2.4.0

Standard mode (WSL native)：Windows 保留 DSH 界面、模型连接和会话管理，Bash、文件工具、搜索、Python 与 Node 在 WSL2 Linux 中执行。

作者：`shuoli-roy`。本版在 DSH Desktop **0.4.0-rc.2** 上验证。保留 MIGRATION.md、README 与上游来源说明。

## 安装（支持一键更新）

在运行 DSH 的 Windows 上安装 Git。打开左侧 **Plugins → Add plugin**，粘贴下面整行，安装并启用：

```text
git+https://github.com/shuoli-roy/dsh-standard-wsl.git#86252fa6deff96bf0720ae8f0afeb67e600ccb58
```

打开 DSH 左侧 **Plugins → Standard mode (WSL native)**（中文界面为 **WSL 原生标准模式**）即可在 Settings 页管理 WSL 权限策略（默认模式与额外可写根目录）。新建会话时选择同名预设。

这个地址固定到完整 40 位提交；只有这种安装方式会在插件页显示可用的更新按钮。请不要把它换成 `#v2.4.0`、`#main` 或 `.tgz` 链接。

## 手动安装（需要手动更新）

从 [Release v2.4.0](https://github.com/shuoli-roy/dsh-standard-wsl/releases/tag/v2.4.0) 下载 `dsh-standard-wsl-2.4.0.tgz` 并核对 SHA-256，再在 **Plugins → Add plugin** 选择本地包安装。不要下载 GitHub 自动生成的 Source code 压缩包。以 `.tgz` 安装的副本不会启用一键更新，请在后续版本中重复手动替换。

安装包 SHA-256：

```text
d23a8c4e2c41a51833b0f4f8609ff88b14d8d38acfd7fc92b51d03e10e007924  dsh-standard-wsl-2.4.0.tgz
```

## 本版改动

- 插件身份改为 `dsh-standard-wsl`，版本 `2.4.0`，作者 `shuoli-roy`；`standard-wsl` 预设 id、行 id 与 WSL 运行时语义保持不变。
- 新增插件页设置入口（Plugins → 插件 → Settings），提供 WSL 策略设置：`defaultMode` 与 `windowsWritableRoots`，可恢复预设默认/清除覆盖。
- 新增顶层包根入口行 `wsl-standard`（`name: dsh-standard-wsl`），让 DSH 客户端模块系统发现并加载新的插件页与更新 UI；原有 WSL 主机行、预设行和运行时语义不变。
- 插件页提供更新检查与一键更新：基于公开 GitHub 标签解析最新版本，调用 DSH 原生 Git 更新流程，失败时由 DSH 保留或恢复旧版。
- 保留 WSL 原生文件系统、搜索、Python/Node 依赖、bubblewrap 策略、PTY 与预设组合逻辑；不改变现有配置存储格式。
- 可通过 DSH UI Enhancement 的“WSL 文件链接”开关（默认开启）在 Windows 桌面中打开 WSL 会话里的 Linux 绝对路径文件链接。
- 新增 DSH 支持的 8 种语言说明（de/en/es/fr/ja/pt/ru/zh）及本地化详情文档。

## 从旧版本迁移

- 旧包名是 `dsh-standard-wsl-roy`。**请先结束相关任务并备份 profile，再在 Plugins 中移除旧包，之后安装本版**，不要在同一个 profile 同时启用新旧包。
- 旧包移除不会删除会话历史、Windows 文件或 WSL 发行版内的文件。若你在 profile 中覆盖过 WSL 策略行，覆盖的 `name:` 断言需要从 `dsh-standard-wsl-roy/...` 改成 `dsh-standard-wsl/...`（行 id 与配置键不变，例如 `wsl-policy-settings`）；修改前请先备份 `cordis.patch.yml`。
- 以后发布新版本时，确认当前副本是从完整 commit 的 Git 地址安装的，即可在插件页直接点更新。DSH 会暂停该插件、移除旧副本并安装目标 commit；安装失败时会恢复旧版，必要时重启 DSH。
- 如果当前副本来自 `.tgz` 下载，页面会提示手动更新：从 Releases 下载对应的新 `.tgz`，在 Plugins 中卸载/替换后重新安装。请勿用分支名、标签名或 Source code 压缩包代替固定提交地址。

## 多语言说明

[English](https://github.com/shuoli-roy/dsh-standard-wsl/blob/v2.4.0/docs/DETAIL.md) · [中文](https://github.com/shuoli-roy/dsh-standard-wsl/blob/v2.4.0/docs/DETAIL.zh.md) · [日本語](https://github.com/shuoli-roy/dsh-standard-wsl/blob/v2.4.0/docs/DETAIL.ja.md) · [Deutsch](https://github.com/shuoli-roy/dsh-standard-wsl/blob/v2.4.0/docs/DETAIL.de.md) · [Español](https://github.com/shuoli-roy/dsh-standard-wsl/blob/v2.4.0/docs/DETAIL.es.md) · [Français](https://github.com/shuoli-roy/dsh-standard-wsl/blob/v2.4.0/docs/DETAIL.fr.md) · [Português](https://github.com/shuoli-roy/dsh-standard-wsl/blob/v2.4.0/docs/DETAIL.pt.md) · [Русский](https://github.com/shuoli-roy/dsh-standard-wsl/blob/v2.4.0/docs/DETAIL.ru.md)

完整说明见 [README](https://github.com/shuoli-roy/dsh-standard-wsl/blob/v2.4.0/README.md)。问题与来源请以仓库内 `NOTICE`、`LICENSE`、`README` 和各语言详情文档为准。
