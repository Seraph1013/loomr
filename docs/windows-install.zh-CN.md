# 在 Windows 上安装、升级和卸载 Loomr

在源码目录里用 PowerShell（5.1 或 7）运行，不需要管理员：

| 做什么 | 命令 |
|---|---|
| 安装或升级 | `.\install.ps1` |
| 先看会改什么 | `.\install.ps1 -DryRun` |
| 退回升级前的版本 | `.\install.ps1 -Rollback` |
| 卸载，保留账本 | `.\uninstall.ps1` |
| 卸载，账本一起删 | `.\uninstall.ps1 -PurgeState` |

脚本被执行策略拦住时，前面加上 `powershell -ExecutionPolicy Bypass -File`。

## 需要什么

- **bun**：只在安装时用来编译。不在 PATH 里也行：把 `bun.exe` 放在任意目录，用 `-BunBin <文件>` 指给脚本。脚本不会替你安装 bun。
- Loomr 的进程都要先关掉，包括 `loomr serve`、正在干活的 worker 和显示着对话的 Herdr 窗口。没关的话脚本会列出是哪些进程，并且什么都不改。

## 东西放在哪

| 内容 | 位置 |
|---|---|
| 程序，每个版本一个文件夹，保留最近几个 | `%USERPROFILE%\.local\share\loomr` |
| `loomr`、`loom`、`feed` 命令 | `%USERPROFILE%\.local\bin`，可用 `-BinDir` 改 |
| 账本（线程和历史） | `%USERPROFILE%\loomr\.state` |
| 你的定制 | Herdr 配置目录下的 `loomr-user`。安装、升级、卸载都不碰 |

装完以后和源码目录无关，移动或删除源码都不影响使用。

## 会改哪些已有文件

- Claude Code、AGY、Codex 的钩子配置，和 Pi 的扩展：加上 Lead 拦截。其他内容不动。
- Herdr 的 `keys.json`：只加 `layout:loomr` 和 `layout:loomr-mine` 两段（内容在 `layouts/keys.windows.json`），你自己写过的那段不动。Herdr 从没打开过时先不建这个文件，等 Herdr 写好它自己的默认键，第一次显示 loomr 布局时再加。
- Herdr 的 `shared.json`：只在当前布局已被新版去掉时，改成 `loomr`。

卸载时，如果这些文件在安装后没有别人改过，会逐字节还原；改过的，只去掉 Loomr 的部分。

## 哪些引擎能用

| 引擎 | 当 Lead | 当隔离的 worker |
|---|---|---|
| claude、agy | 能 | 能 |
| codex、pi | 能 | 不能，派工会被拒绝 |
| droid | 能，只在 Windows 上 | 不能，派工会被拒绝 |

- droid 的拦截和模型写在一个只给这次 Lead 用的设置文件里，不改你的 `~/.factory`。模型名不在 droid 的列表里时不会启动，因为 droid 会不声不响地换成别的模型。
- droid 执行命令前会按你自己的设置请你批准。

## 从旧版升级

- 旧账本 `feed-v2.jsonl` 会迁移成 `loomr.db`。旧文件原样留在 `backup-pre-sqlite-日期` 文件夹里。
- 新版已经没有的模块、布局、主题会清掉；你自己加的，或你改过的，保留。
- **新版要放在和旧版不同的目录**。旧版的模块是直接链接到源码目录的，在原目录切换代码会让旧版失效，之后退不回去。
- `-Rollback` 会把文件和账本一起退回。升级后新写的线程旧版看不到，保存在 `loomr.db.rolled-back-日期`。

## 中断了怎么办

再运行一次同一个脚本。它在动手之前就写好了记录，会先还原到那次操作之前，再重新做。

## 编译出的程序被拦

智能应用控制偶尔会拦下刚编译的、没有签名的程序。脚本会自动换编译选项重试三次；还不行就过一会儿再运行。不要为此关闭智能应用控制，关掉后不一定能重新打开。

## 主题的来源

loomr 布局使用 `flockbook` 和 `flockbook-light` 两个主题，来自 [Flockbook](https://github.com/minchenlee/flockbook)（MIT，Copyright (c) 2026 Minchen Lee），随 Loomr 一起安装，许可全文在 `themes/LICENSE-flockbook`。你已经有同名主题时用你自己的。
