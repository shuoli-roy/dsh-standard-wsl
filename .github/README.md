# WSL 原生标准模式 · 2.3.1

新建会话，选择 **Standard mode (WSL native)**。本版修正从安装目录运行时意外载入旧版 DSH 的问题。需要已配置的 WSL2 发行版。

### 从私有 GitHub 仓库安装

适用于 DSH Desktop 0.4.0-rc.1。在 **插件 → 添加插件 → 包名或地址** 粘贴下面一行，安装后确认启用。

```text
git+https://github.com/shuoli-roy/dsh-standard-wsl-roy.git#v2.3.1
```

需在运行 DSH 的 Windows 账户下预先配置有读取权限的 Git 凭据。不要在地址中填写令牌。优先使用[对应 Release](https://github.com/shuoli-roy/dsh-standard-wsl-roy/releases/tag/v2.3.1) 中固定到完整提交号的地址。升级前请结束涉及此插件的任务并保留旧包；若 DSH 提示已安装，先在插件管理器卸载同名包再安装新版，按提示决定是否重启。

**离线备份**：登录 GitHub 后从该 Release 下载 `dsh-standard-wsl-roy-2.3.1.tgz`，核对 SHA-256 后用插件管理器安装本地文件。不要选择 GitHub 自动生成的 Source code，也不要把私有附件的临时下载链接当作永久安装地址。

```text
90363bc37845fe19a673c4379f48cc6149a123352e28486ce07763e0016e8829
```

仓库根目录是可安装的预构建插件，保留包内原有说明及署名。详见[使用说明](https://github.com/shuoli-roy/dsh-standard-wsl-roy/blob/v2.3.1/README.md)。
