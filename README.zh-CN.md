<p align="right"><a href="README.md">English</a> · <b>简体中文</b></p>

<p align="center"><img src="assets/loomr-logo.svg" width="160" alt="Loomr"></p>

<h3 align="center">一款基于 Herdr-Core 的 AI Agent 编排系统：一个 Lead，多个并行 worker，每个决定、每份证据都有账可查。</h3>

<div align="center">

基于 [Herdr](https://herdr.dev)（[herdr-core / hc](https://github.com/herdrdev/herdr-core)）构建 · 桌面端原生 mod fork 自 [Flockbook](https://github.com/minchenlee/flockbook)（MIT）

</div>

<p align="center">
  <a href="#三分钟上手"><b>快速上手</b></a> ·
  <a href="#为什么用-loomr它怎么运转"><b>工作原理</b></a> ·
  <a href="#常用命令"><b>常用命令</b></a> ·
  <a href="#干净卸载零残留"><b>卸载</b></a>
</p>

<p align="center"><img src="assets/readme-hero.png" width="960" alt="Loomr 工作台：左侧是工作区和运行中的 worker，中间是与 Lead 的对话和一张待决卡片，右侧是线程"></p>

<p align="center"><sub>真实的 Loomr Web 界面，内容为演示数据。</sub></p>

## 看看 Loomr 怎么干活

### 1. 一个 Lead，多个 worker 并行

把想做的事告诉 Lead。它把工作拆成线程，分给 Claude Code、AGY、Codex 或 Pi 去做；每个 worker 都有自己的 git worktree，并行时不会改到同一份检出。

左侧栏实时显示每个工作区、它的 Lead 和 worker。红色的 `!` 标出正在等你的那一个，其余的不用管。

### 2. 没有噪音的 Lead 对话

直接用 `hc`（`herdr-core`）编排时，worker 的进度、`<hc from="...">` 通知和工具调用全都涌进 Lead 的窗口，你和 Lead 的对话被淹没。

**Quiet Lead chat** 把每一段这样的后台消息折叠成一个小标签，例如 `2 notes · 4 quiet tool calls`，想看细节时点开就行。留在屏幕上的，只有你和 Lead 的一对一对话，以及需要你拍板的审批卡片。Herdr 桌面 mod 和 Web 工作台都默认开启。

### 3. 一键拍板，桌面和手机都行

worker 需要你决定时，不会卡在某个没人看的终端里。问题会变成一张卡片，同时出现在 Chat 和 Inbox：选项写清楚，推荐项标出来。点一下，答案就发给 worker，并记进线程。桌面上的 Herdr 和手机上的网页用法一致。

<p align="center"><img src="assets/readme-mobile.png" width="320" alt="手机上的 Loomr：一张待决卡片，两个选项，其中一个标为推荐，下方是输入框"></p>

### 4. 先有证据，才算完成

这里没有「完成」按钮。worker 交的是证据：跑了什么命令、退出码是多少、在哪个 commit 上跑的。只有针对同一个 commit 记录了一次通过的验收，线程才会变成 `VERIFIED`。点开任意线程，都能从 intent 一路看到证据。

<p align="center"><img src="assets/readme-ledger.png" width="900" alt="一条已验证线程的事件链：intent、dispatched、progress，以及带命令、exit 0 和 commit 的 evidence"></p>

## 三分钟上手

**必须先装 Herdr 和 `herdr-core`（`hc`），再装 Loomr 和它的 Herdr mod。** 这两样 Loomr 都不自带：`hc` 让 agent 终端持续在线，Herdr 桌面应用承载 `loomr` mod。

另外需要 macOS 或 Linux，以及至少一个 agent CLI：Claude Code（`claude`）、AGY（`agy`）、Codex（`codex`）或 Pi（`pi`），都可以当 Lead 或 worker。

**1. 先安装 Herdr 和 `hc`**

- **Herdr 桌面应用：** 从 [herdr.dev](https://herdr.dev) 获取。
- **`herdr-core`（`hc`）：** 运行下面的安装命令，再用 `hc --version` 确认能用。
- **[Bun](https://bun.sh)：** 必需，用来编译 `loomr`。

```sh
curl -fsSL https://releases.herdr.dev/core/install.sh | sh
```

**2. 再安装 Loomr（CLI + Herdr mod）**

```sh
cd ~ && git clone https://github.com/victorGPT/loomr.git && cd loomr && ./install.sh
```

CLI 和 `loomr` mod 都在这一个仓库里。请克隆到 `~/loomr`：账本就在其中的 `.state/feed-v2.jsonl`。另外确认 `~/.local/bin` 在 `PATH` 里。

**3. 在你的仓库里启动 Lead**（在 Herdr 终端中运行）

```sh
cd ~/your-repo
loomr lead --agent claude          # 也可以是 agy（默认）、codex 或 pi
```

**4. 打开你的屏幕**

- **桌面：** 把 Herdr 切到 `loomr` 布局。
- **手机、平板或另一台电脑：** 运行 `loomr serve`，打开 `http://127.0.0.1:4200`。要从其他设备经 Tailscale 访问，用 `loomr serve --host <tailnet IP>`，或保持 `127.0.0.1`，外面套一层 `tailscale serve`。没有登录：tailnet 就是访问边界。

然后告诉 Lead 你想交付什么。

| 标签页 | 内容 |
| --- | --- |
| **Chat** | 你和 Lead 的直接对话，可发文字和截图 |
| **Inbox** | 只放等你拍板的决定；可以推迟 `1d` 或 `3d`，到期自动回来 |
| **Threads** | 全部工作，可搜索；点 `Quote` 把线程引用进 Chat 输入框 |

<details>
<summary><b><code>install.sh</code> 会改动你机器上的哪些东西</b></summary>

- 编译 `bin/loomr`，链接到 `~/.local/bin/loomr`，另有别名 `loom` 和 `feed`。
- 把 Loomr 的 layout、theme、mod 链接进 `~/.config/herdr-app`。原生 `loomr` Herdr mod 就在本仓库的 `mods/loomr`，无需再克隆别的仓库；想用别处的副本，运行 `LOOMR_MOD_SRC=<目录> ./install.sh`。
- 缺少聊天辅助程序 `flockbook-modfeed` 时，从 [Flockbook release](https://github.com/minchenlee/flockbook/releases/latest) 下载，校验 SHA256 后装进 `~/.config/herdr-app/flockbook/bin`。只装这一个二进制，不装 Flockbook 的 mod、layout 或 theme。离线时运行 `LOOMR_SKIP_MODFEED=1 ./install.sh`；之后不带它重跑 `./install.sh`，Chat 才能读取 agent 会话。
- 往 `~/.claude/settings.json` 添加 `loomr guard` 钩子。
- `~/.claude/skills` 和 `~/.agents/skills` 存在时，把 `loomr` 与 `lead` 两个 skill 链接进去。

可以重复运行；[卸载](#干净卸载零残留)会逐项撤销。

</details>

## 为什么用 Loomr，它怎么运转

跑一个编码 agent 很简单。跑五个，就要盯五个终端，问题晾了一小时才看到，「测试全过」背后却什么都没有。Loomr 让你只和一个对象说话，只信一份记录。

它跑两个循环：外环是你通过对话指挥 Lead；内环是 Lead 把线程派给 worker，并检查交回来的东西。

```
  You ──── Chat ────▶ Lead ── loomr post --launch ──▶ Worker（独立 worktree）
   ▲                       ▲                                        │
   │ Inbox                 │ evidence                               │ loomr reply
   │ (blocked)             │                                        ▼
   └───────────────────────┴──────────── Thread ◀── progress · evidence · blocked
                                          （只追加的账本）
                                               │
                                     loomr verify ──▶ VERIFIED
```

**Chat 是对讲机，Thread 是账本。** Chat 用来指挥，说过可以忘。线程是一条只追加、从不修改的事实链（intent、dispatch、progress、evidence、blocked、decision）。状态由这些事实推导出来，谁也不能手动改。放弃或被取代的工作以 `WITHDRAWN` 或 `SUPERSEDED` 收尾，记录仍然保留。

**一个全能 Lead，skill 可插拔。** 不需要配置一整套 agent 角色。Lead 的工作规则是一个 skill（[`skills/lead`](skills/lead/SKILL.md)），worker 遵循另一个（[`skills/loomr`](skills/loomr/SKILL.md)）。想让它们更专精，给你已经在用的 agent 加 skill 就行。`loomr guard` 让 Lead 专心拆票、派活，而不是自己改业务代码。

**Golden Path：验收靠脚本，不靠感觉。** 在本仓库，`scripts/harness.sh` 是验收和收尾的唯一默认路径，与它验收的代码一起做版本管理。任何仓库都可以采用同一份契约：

| 契约 | 规则 |
| --- | --- |
| `check` | 只读验收，任何检出或 worktree 都能跑；worker 交的证据就是它 |
| `ship` | 在主检出里收尾：`check`、安装、重启、线上探测；合并、回收、推送需显式开启 |
| `GREEN` / `RED` | `GREEN` 写明对哪个 commit 成立；`RED` 停在第一处违约，给出阶段和日志 |
| Drift & Stop-the-line（漂移即停线） | 仓库超出契约时先停下，修好契约和它的测试再重跑，绝不绕过 |
| Contract Ratcheting（契约棘轮） | 每个坑都变成一条由测试锁住的规则；过时规则只能通过 Contract Pruning 移除，契约和测试在同一个 commit 里改 |

```sh
scripts/harness.sh check
scripts/harness.sh ship --merge <branch> --retire [--push]
```

## 常用命令

这些命令大多由 Lead 和 worker 替你执行。它们就是普通的 CLI 命令，你也可以自己跑。

| 命令 | 作用 |
| --- | --- |
| `loomr lead` | 在当前目录启动仓库的 Lead（`--agent agy\|claude\|codex\|pi`、`--model <m>`、`--name <label>`） |
| `loomr ls` | 列出线程，blocked 优先；`--all` 连已退役的一起列 |
| `loomr show <T>` | 线程状态与事件链；`--since <cursor>` 只看新增 |
| `loomr post --repo <r> --title "..." --launch --model <m>` | 发一条线程，并在独立 worktree 里启动 worker |
| `loomr reply <T> --kind evidence\|blocked` | 交证据（`--cmd "..." --exit 0 --head <sha>`）或请你决定（`--blocked-kind needs_input\|awaiting_approval --option A --option B`） |
| `loomr verify --repo <r> --head <sha> --cmd "..." --exit 0 --retire` | 记录对该 commit 的一次验收；通过后对应线程变为 `VERIFIED`，`--retire` 再回收它们的终端和 worktree |
| `loomr withdraw <T>` | 永久撤下一条线程（追加一条事实，不是删除） |
| `loomr serve` | Web 和手机页面，默认 `127.0.0.1:4200`（`--host`、`--port`） |

手动走完一轮：

```sh
loomr post --repo your-repo --title "修复登录跳转" --body "bun test 通过即完成" --launch --model opus
loomr ls
loomr show <T>
loomr verify --repo your-repo --head <sha> --cmd "bun test" --exit 0 --retire
```

关于 `loomr lead`：

- 一个仓库一个 Lead。已有 Lead 在线时，再次运行 `loomr lead` 会拒绝并指出是哪一个；需要交接时用 `--force` 再开一个。
- 默认 agent 是 `agy`，用 `LOOMR_LEAD_AGENT` 修改。使用 `claude` 时还会禁用 `Edit`、`Write` 和 `NotebookEdit`。
- 给在线的 Lead 改名：`loomr lead rename <terminal> --name <label>`，或在网页侧栏、Herdr 侧栏里双击它。
- 旧命令 `loomr orch` 和 `LOOMR_ORCH_AGENT` 仍可用，是兼容别名。

`loomr --help` 列出全部命令和参数。

## 干净卸载，零残留

```sh
./uninstall.sh --dry-run       # 列出将删除或恢复的每一项，不做任何改动
./uninstall.sh                 # 逐项撤销 install.sh；保留 .state（你的线程和历史）
./uninstall.sh --purge-state   # 另外删除 .state、bin/ 以及 Herdr 里 Loomr mod 的数据
```

它只删 Loomr 加过的东西：指向 Loomr 仓库（或已链接的 `loomr` mod）的符号链接、带 Loomr 自有标记的 `loomr-flockbook` 副本、`loomr guard` 钩子、`keys.json` 里的两条条目，以及存在时的 `com.local.loomr-serve` launchd 服务。聊天辅助程序 `flockbook-modfeed` 只有是 Loomr 装的、且之后没再装过 Flockbook 本体时才会删除。**它从不碰 Herdr 自带的 mod（包括 Flockbook 自己的 `mods/flockbook`）或你的任何其他文件。** 认不出的东西一律打印 `keep` 并原样保留。

## 基于与致谢

- **[Herdr](https://herdr.dev) 与 [`herdr-core`（`hc`）](https://github.com/herdrdev/herdr-core)**：持久终端运行时和桌面宿主，Loomr 的实时 agent 会话和原生 `loomr` mod 都跑在上面。
- **[Flockbook](https://github.com/minchenlee/flockbook)**，作者 Minchen Lee（MIT，见 [`mods/loomr/LICENSE`](mods/loomr/LICENSE)）：Loomr 原生 Herdr mod（`mods/loomr`）fork 自这个上游项目。`mods/loomr-flockbook` 是一份补丁，用你已安装的 Flockbook 构建出 Loomr 变体。Chat 还通过 Flockbook 的 `flockbook-modfeed` 辅助程序读取 agent 会话；缺少时由 `install.sh` 从 Flockbook 的 release 下载。
- **Loomr** 在此之上提供：只追加的线程账本（`feed-v2.jsonl`）、Lead/Worker 编排协议与 CLI、单 Lead 守卫、手机与 Web 工作台，以及 `scripts/harness.sh` 的 Golden Path 契约。

---

Agent 协议、事件字段与状态规则：[AGENT.md](AGENT.md)。
许可证：[MIT](LICENSE)，Copyright (c) 2026 victorGPT。
