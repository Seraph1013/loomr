<p align="right"><a href="README.md">English</a> · <b>简体中文</b></p>

# Loomr

用老板视角驾驭 AI 编码 agent 的工作台：你只和一个 Lead 对话，它把票派给 worker，每张票都是一条可审计的线程。

## 1. Loomr 是什么

Loomr 跑两个循环：外环是你通过对话指挥唯一的 **Lead**，内环是 Lead 把工作拆成**线程**，再在各自的 git worktree 里拉起 **worker**（Claude Code、AGY、Pi、Codex）。线程是一条只追加、从不修改的事实链（intent、dispatch、progress、evidence、blocked、verify）。没有「完成」按钮：线程只会是 `VERIFIED`（一次通过的 `verify` 对上了它的证据 commit）、`WITHDRAWN` 或 `SUPERSEDED`。**Chat 是对讲机，Thread 是账本。**

```
  你 ──── Chat ────▶ Lead ── loomr post --launch ──▶ Worker（独立 worktree）
   ▲                   ▲                                    │
   │ Inbox             │ evidence                           │ loomr reply
   │（等你拍板）        │                                    ▼
   └───────────────────┴──────────── Thread ◀── progress · evidence · blocked
                                     （只追加的账本）
                                          │
                                loomr verify ──▶ VERIFIED
```

## 2. 环境与安装

| 需要 | 用途 |
| --- | --- |
| macOS 或 Linux | 安装脚本是 POSIX `sh` |
| [Bun](https://bun.sh) | 必需：`install.sh` 把 `cli/feed.js` 编译成 `bin/loomr` |
| Herdr + `hc` | 桌面应用及其终端 CLI：worker 的实时终端、`loomr` 布局 |
| Claude Code（`claude`）、AGY（`agy`）、Pi（`pi`） | 可选：按需选作 Lead 或 worker 的 agent |

克隆到 `~/loomr`（账本固定在 `~/loomr/.state/feed-v2.jsonl`）并安装：

```sh
cd ~ && git clone https://github.com/victorGPT/loomr.git && cd loomr && ./install.sh
```

`install.sh` 会编译 `bin/loomr`，链接到 `~/.local/bin/loomr`（另有别名 `loom`、`feed`；请确认 `~/.local/bin` 在 `PATH` 里），把 Loomr 的 layout、theme、mod 链接进 `~/.config/herdr-app`，往 `~/.claude/settings.json` 装 `loomr guard` 钩子，并在 `~/.claude/skills` / `~/.agents/skills` 存在时链接 `loomr` 与 `lead` 两个 skill。可重复运行。

**Herdr 桌面 mod 已内置。** 绘制 Herdr `loomr` 布局（侧栏、对话、Resources）的原生 `loomr` mod 就在本仓库的 `mods/loomr`，无需再克隆别的仓库：`install.sh` 会把它链接到 `~/.config/herdr-app/mods/loomr`，并一并链接 `layouts/loomr.json`。想改用别处的 mod 副本，用 `LOOMR_MOD_SRC=<目录> ./install.sh`。

## 3. 三分钟上手

**在你的仓库里启动 Lead：**

```sh
cd ~/your-repo
loomr lead                         # 默认 agy（或设 LOOMR_LEAD_AGENT）
loomr lead --agent claude --model opus
```

`loomr lead` 接受 `--agent agy|claude|pi` 和 `--model <m>`，用仓库的 L0 brief 热启动 agent，并为该会话打开 guard（在 Herdr 的 `hc` 终端里生效；`--agent claude` 在任何地方都生效），让 Lead 专心拆票、派活，而不是自己改业务代码。用 `claude` 时还会禁用 `Edit`、`Write`、`NotebookEdit`。旧命令 `loomr orch` 和环境变量 `LOOMR_ORCH_AGENT` 仍可用，是兼容别名。

**选一块屏幕：**

- **桌面：** 把 Herdr 切到 `loomr` 布局。
- **手机 / 平板 / 另一台电脑：** 运行 `loomr serve`，打开 `http://127.0.0.1:4200`。走 Tailscale 时用 `loomr serve --host <tailnet IP>`，或保持 `127.0.0.1` 再套一层 `tailscale serve`。没有登录：tailnet 就是访问边界。页面里的 **Chat** 直接连到 Herdr 里正在运行的 Lead；可以发图片（PNG、JPEG、WebP、GIF），点任意图片在灯箱里查看。

**日常怎么用，三个标签页：**

| 标签页 | 内容 |
| --- | --- |
| **Chat** | 你和 Lead 的 1v1 通道：下指令、发截图 |
| **Inbox** | 只放等你拍板的决定，一键点选项回答；`1d` / `3d` 稍后提醒，到期自动回来 |
| **Threads** | Active 线程展开成完整卡片；其余分组折叠成一行标题，点开再看；唯一的 `Quote` 操作把线程引用进 Chat 输入框 |

## 4. 常用命令

| 命令 | 作用 |
| --- | --- |
| `loomr lead` | 在当前目录启动仓库的 Lead（`--agent agy\|claude\|pi`，`--model <m>`） |
| `loomr ls` | 列出线程，blocked 优先；`--all` 连已退役的一起列 |
| `loomr show <T>` | 线程状态与事件链；`--since <cursor>` 只看新增 |
| `loomr post --repo <r> --title "..." --launch` | 发一条线程并在独立 worktree 里拉起 worker（默认 worker 是 `claude`，此时 `--launch` 需要 `--model <m>`） |
| `loomr reply <T> --kind evidence\|blocked` | worker 交证据（`--cmd "..." --exit 0 --head <sha>`）或向你提问（`--blocked-kind needs_input\|awaiting_approval --option A --option B`） |
| `loomr verify --repo <r> --head <sha> --cmd "..." --exit 0 --retire` | 记录对该 commit 的一次验收；通过则对应线程变为 `VERIFIED`，`--retire` 随后回收其 worker 终端和 worktree |
| `loomr withdraw <T>` | 永久撤下一条线程（追加一条事实，不是删除） |
| `loomr serve` | Web / 手机页面，默认 `127.0.0.1:4200`（`--host`、`--port`） |

一次完整往返：

```sh
loomr post --repo your-repo --title "修复登录跳转" --body "bun test 通过即完成" --launch --model opus
loomr ls
loomr show <T>
loomr verify --repo your-repo --head <sha> --cmd "bun test" --exit 0 --retire
```

`loomr --help` 列出全部命令和参数。

## 5. 干净卸载，零残留

```sh
./uninstall.sh --dry-run       # 列出将删除或恢复的每一项，不做任何改动
./uninstall.sh                 # 逐项撤销 install.sh；保留 .state（你的线程和历史）
./uninstall.sh --purge-state   # 另外删除 .state、bin/ 以及 Herdr 里 Loomr mod 的数据
```

它只删 `install.sh` 加过的东西：指向 Loomr 仓库的符号链接（或已链接的 `loomr` mod）、带 Loomr 自有标记的 `loomr-flockbook` 副本、三个 `loomr guard` 钩子、`keys.json` 里的两条条目，以及存在时的 `com.local.loomr-serve` launchd 服务。**它从不碰 Herdr 自带的 mod（包括 Flockbook 自己的 `mods/flockbook`）或你的任何其他文件**：认不出的东西一律打印 `keep` 并原样保留。

---

Agent 协议、事件字段与状态规则：[AGENT.md](AGENT.md)。
许可证：[MIT](LICENSE)，Copyright (c) 2026 victorGPT。
致谢：Herdr 的 `loomr` mod（`mods/loomr`）基于 Minchen Lee 的 [Flockbook](https://github.com/minchenlee/flockbook)（MIT，见 [mods/loomr/LICENSE](mods/loomr/LICENSE)），并通过 Flockbook 的 `flockbook-modfeed` 辅助程序与 agent 通信。
