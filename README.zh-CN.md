<p align="right"><a href="README.md">English</a> · <b>简体中文</b></p>

<p align="center"><img src="assets/loomr-logo.svg" width="160" alt="Loomr"></p>

<h3 align="center">一款基于 Herdr-Core 的 AI Agent 编排系统：一个 Lead，多个并行 worker，每个决定、每份证据都有账可查。</h3>

<div align="center">

基于 [Herdr](https://herdr.dev)（[herdr-core / hc](https://github.com/herdrdev/herdr-core)）构建 · 桌面端原生 mod fork 自 [Flockbook](https://github.com/minchenlee/flockbook)（MIT）

</div>

<p align="center">
  <a href="#三分钟上手"><b>快速上手</b></a> ·
  <a href="#方法论loomr-如何编排-agent"><b>方法论</b></a> ·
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

### 方式一：直接让你的 AI Agent 帮你装

把下面这段贴给 Claude Code、Codex、AGY 或 Pi：

```text
帮我在这台机器上安装 Loomr，按顺序一步步来。任何一步失败，或输出里出现 "refuse:"，就停下来把输出给我看。

1. 检查 `hc --version` 和 `bun --version` 能不能用。
   - 没有 hc：macOS/Linux 运行 `curl -fsSL https://releases.herdr.dev/core/install.sh | sh`；
     Windows 则按 https://github.com/herdrdev/herdr-core 的说明安装 Windows 版 herdr-core（hc）
   - 没有 bun：按 https://bun.sh 的说明安装
   - 提醒我：想用桌面布局的话，还要从 https://herdr.dev 安装 Herdr 桌面应用。
2. 把 https://github.com/victorGPT/loomr.git 克隆到 ~/loomr；如果那里已经是 Loomr 仓库，
   就改为在里面运行 `git pull --ff-only`。然后在 ~/loomr 里运行 ./install.sh（Windows PowerShell 里运行 .\install.ps1）。
3. 确认 ~/.local/bin 在我的 PATH 里，再运行 `loomr config`，告诉我 Lead 和 worker 分别会用哪个
   agent 和模型。如果显示 worker 的 model 是 unset，先问我想用哪个模型，再用
   `loomr config set worker.model <模型>` 保存。
4. 不要自己启动 Lead。把我要在 Herdr 终端里运行的完整命令给我：
   `cd <我的仓库> && loomr lead`；只有我想换掉默认 agent 时才加 --agent。
```

装好后，运行它给你的命令，再按下面[手动安装](#方式二手动安装)的第 4 步打开屏幕。

### 方式二：手动安装

**必须先装 Herdr 和 `herdr-core`（`hc`），再装 Loomr 和它的 Herdr mod。** 这两样 Loomr 都不自带：`hc` 让 agent 终端持续在线，Herdr 桌面应用承载 `loomr` mod。

另外需要 macOS、Linux 或 Windows 10/11 x64（原生，无需 WSL），以及至少一个 agent CLI：Claude Code（`claude`）、AGY（`agy`）、Codex（`codex`）或 Pi（`pi`），都可以当 Lead 或 worker。

**1. 先安装 Herdr 和 `hc`**

- **Herdr 桌面应用：** 从 [herdr.dev](https://herdr.dev) 获取。
- **`herdr-core`（`hc`）：** 运行下面的 macOS/Linux 安装命令（Windows 从它的 [release 页面](https://github.com/herdrdev/herdr-core) 安装 Windows 版），再用 `hc --version` 确认能用。
- **[Bun](https://bun.sh)：** 必需，用来编译 `loomr`。

```sh
curl -fsSL https://releases.herdr.dev/core/install.sh | sh
```

**2. 再安装 Loomr（CLI + Herdr mod）**

macOS 或 Linux：

```sh
cd ~ && git clone https://github.com/victorGPT/loomr.git && cd loomr && ./install.sh
```

Windows 10/11 x64（Windows PowerShell 5.1 或 PowerShell 7+，无需 WSL、Git Bash 或管理员权限）：

```powershell
cd $HOME
git clone https://github.com/victorGPT/loomr.git loomr
cd loomr
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

`install.ps1` 用 Bun 编译 `bin\loomr.exe`，把 `loomr.exe`、`loom.exe`、`feed.exe` 装进 `%USERPROFILE%\.local\bin`，并写入 `%USERPROFILE%\.config\herdr-app\loomr\paths.json`，这样即使新终端还没刷新 `PATH`，Herdr 桌面应用也能找到 CLI。用 `.\install.ps1 -AddToPath` 把该目录加入用户 `PATH`，或按它打印的提示操作（不加 `-AddToPath` 时脚本只读 `PATH`；`-NoPathEdit` 连提示也不打印）。Windows 上 layout 和 theme 是**复制**进 `%USERPROFILE%\.config\herdr-app` 的（不是链接），所以 **`git pull` 之后要重新运行一次 `.\install.ps1`**，刷新复制过去的文件、`mods\loomr` junction 和聊天辅助程序。聊天辅助程序是原生 `flockbook-modfeed.exe`：`install.ps1` 用 Bun 编译 `cli\modfeed.js`，或设置了 `FLOCKBOOK_RELEASE_URL` 时下载并校验 SHA-256；离线时加 `-SkipModfeed`（或设置 `LOOMR_SKIP_MODFEED=1`）。`-HerdrAppHome <目录>`、`-BinDir <目录>`、`-ModSrc <目录>` 可覆盖默认位置。

CLI 和 `loomr` mod 都在这一个仓库里。请克隆到 `~/loomr`（Windows 上是 `$HOME\loomr`）：账本就在其中的 `.state/feed-v2.jsonl`。另外确认 `~/.local/bin`（Windows 上是 `%USERPROFILE%\.local\bin`）在 `PATH` 里。

**3. 在你的仓库里启动 Lead**（在 Herdr 终端中运行）

```sh
cd ~/your-repo
loomr lead          # 自动使用已安装的 agent CLI；也可以指定：--agent claude|agy|codex|pi
```

Windows PowerShell 里，只要 `%USERPROFILE%\.local\bin` 在 `PATH` 里，同样的命令也能直接运行。

**4. 打开你的屏幕**

- **桌面：** 把 Herdr 切到 `loomr` 布局（Windows 上 `git pull` 后要重跑 `.\install.ps1`，更新复制过去的 `loomr.json` 布局和 theme）。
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

<details>
<summary><b><code>install.ps1</code> 在 Windows 上会改动哪些东西</b></summary>

- 编译 `bin\loomr.exe`，把 `loomr.exe`、`loom.exe`、`feed.exe` 装进 `%USERPROFILE%\.local\bin`，并记录在 `.loomr-bin-manifest.json`；不是 Loomr 装的二进制会拒绝覆盖。
- 用 Bun 把 `flockbook-modfeed.exe` 编译进 `%USERPROFILE%\.config\herdr-app\flockbook\bin`（设置了 `FLOCKBOOK_RELEASE_URL` 时改为下载 Windows release 资产并校验 SHA-256），再写 `.loomr-installed` 标记。只装这一个二进制，不装 Flockbook 的 mod、layout 或 theme。
- 把 `mods\loomr` 和所有 `mods\spec01-*` 作为目录 junction 链接进去（无需管理员权限；`spec01-kit\*.js` 会复制到各 mod 的 `kit\` 目录），装了 Flockbook 时运行 `mods\loomr-flockbook\patch.js`。
- 把 `layouts\*.json` 和 `themes\*.json` 复制进 `%USERPROFILE%\.config\herdr-app`（Windows 上 layout/theme 是副本，`git pull` 后要重跑 `.\install.ps1`），记录到 `.loomr-manifest.json`，缺少 `layout:loomr` 时补进 `keys.json`。
- 写入 `%USERPROFILE%\.config\herdr-app\loomr\paths.json`，让 Herdr GUI 在新终端刷新 `PATH` 之前也能找到 `loomr.exe`。
- 往 `~/.claude/settings.json` 添加 `loomr guard` 钩子；`~/.claude/skills` 和 `~/.agents/skills` 存在时，把 `loomr`、`lead` 两个 skill 以 junction 链进去。

可以重复运行；[卸载](#干净卸载零残留)会逐项撤销。

</details>

### 配置你的 Agent 与模型

不做任何配置时，Loomr 会自动使用 `PATH` 上已安装的 agent CLI：Lead 依次找 `agy`、`claude`、`codex`、`pi`，worker 依次找 `claude`、`codex`、`agy`、`pi`，用找到的第一个。想自己指定，就把下面任意一段贴进 `~/.config/loomr/config.json`（没有就新建）：

**只用 Claude Code**

```json
{
  "lead":   { "agent": "claude", "model": "opus" },
  "worker": { "agent": "claude", "model": "opus" }
}
```

**只用 Codex**

```json
{
  "lead":   { "agent": "codex" },
  "worker": { "agent": "codex" }
}
```

**只用 AGY**

```json
{
  "lead":   { "agent": "agy" },
  "worker": { "agent": "agy" }
}
```

**混用：AGY 当 Lead，Claude Code 当 worker（也可以换成 `codex`）**

```json
{
  "lead":   { "agent": "agy" },
  "worker": { "agent": "claude", "model": "opus" }
}
```

`model` 可以不写，不写就用该 CLI 自己的默认模型。只有 `claude` worker 例外：必须在这里或用 `--model` 指定模型。

```sh
loomr config                          # 查看 Lead 和 worker 实际会用什么，以及每个值来自哪里
loomr config set worker.agent codex   # 不打开文件，直接改一个值
```

- **优先级从高到低：** `--agent` / `--model`；环境变量 `LOOMR_LEAD_AGENT`、`LOOMR_LEAD_MODEL`、`LOOMR_WORKER_AGENT`、`LOOMR_WORKER_MODEL`；配置文件（可用 `LOOMR_CONFIG` 换一个路径）；`PATH`。
- **模型只跟着它的 agent 走。** 用上面的 Claude Code 配置时，`loomr lead --agent codex` 会用 Codex 自己的默认模型，不会带上 `opus`。
- **拦截跨厂商混用。** `--agent agy --model claude-opus-5-5-high` 会直接报错，并告诉你该用哪个 agent；此时还没有创建任何线程或 worker。Pi 支持多家模型，不做检查。

## 方法论：Loomr 如何编排 Agent

跑一个编码 agent 很简单。跑五个，就要盯五个终端，问题晾了一小时才看到，「测试全过」背后却什么都没有。Loomr 把工作放进两个循环：外环是你通过对话指挥 Lead；内环是 Lead 把线程派给 worker，并检查交回来的东西。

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

两个循环都遵循六条原则。代码能检查的，由 CLI、guard 钩子和 harness 强制执行；其余的由两份简短的 skill 规定：[`skills/lead`](skills/lead/SKILL.md) 和 [`skills/loomr`](skills/loomr/SKILL.md)。

1. **任务式指挥（Mission Command），不做微观管理。** Lead 只交代起始状态、机器可检查的验收标准，以及互不重叠的 `OWNS` / `MUST NOT TOUCH` 边界；「怎么做」由 worker 在独立的 git worktree 里决定。`loomr guard` 会拦住 Lead 亲自改业务代码。
2. **例外管理（Management by Exception）。** 可逆的决定归 worker。只有不可逆的操作（生产部署、密钥、对外承诺）和产品、品味上的取舍，才会变成 `blocked` 卡片，等你一键拍板。
3. **一个全能 Lead，skill 可插拔。** 把前沿模型拆成产品、前端、后端几个角色来扮演，只会割裂上下文。每个仓库只有一个全能 Lead（`loomr lead` 会拒绝启动第二个），领域规则通过 skill 和仓库自己的 harness 接入。
4. **Chat 是对讲机，Thread 是账本。** 原始对话留在会话里作冷存档，被否掉的想法不会污染下游 agent。事实（`intent`、`decision`、`evidence`、`verify`）写进只追加的账本，agent 按渐进式披露（Progressive Disclosure）读取，需要多深就读多深：L0 `brief` → L1 `show --since` → L2 `body`。
5. **证明绑定 `HEAD`。** 线程状态由事实推导，谁也不能手动改：证据写的是哪个 commit，就要在那个 commit 上有一次通过的 `loomr verify`，才会变成 `VERIFIED`。验收另有 2 轮熔断，防止无休止地重试：两轮不过，Lead 必须修正验收标准或边界，或者发起 `blocked`。
6. **Golden Path 与契约棘轮（Contract Ratcheting）。** 验收和发布都是可执行的契约，与它验收的代码一起做版本管理。契约漂移时立即停线（Drift & Stop-the-line），把契约和它的测试一起修好，绝不绕过。每个坑都变成一条由测试锁住的规则，只能通过 Contract Pruning 移除。

本仓库的 Golden Path 是 `scripts/harness.sh`，任何仓库都可以采用同一份契约：

| 契约 | 规则 |
| --- | --- |
| `check` | 只读验收，任何检出或 worktree 都能跑；worker 交的证据就是它 |
| `ship` | 在主检出里收尾：`check`、安装、重启、线上探测；`--merge <branch>`、`--retire`、`--push` 需显式开启 |
| `GREEN` / `RED` | `GREEN` 写明对哪个 commit 成立；`RED` 停在第一处违约，给出阶段和日志 |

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
- 不带 `--agent` 时按[你的配置](#配置你的-agent-与模型)选择；没有配置时，装了 `agy` 就用 `agy`。使用 `claude` 时还会禁用 `Edit`、`Write` 和 `NotebookEdit`。
- 给在线的 Lead 改名：`loomr lead rename <terminal> --name <label>`，或在网页侧栏、Herdr 侧栏里双击它。
- 旧命令 `loomr orch` 和 `LOOMR_ORCH_AGENT` 仍可用，是兼容别名。

`loomr --help` 列出全部命令和参数。

## 干净卸载，零残留

```sh
./uninstall.sh --dry-run       # 列出将删除或恢复的每一项，不做任何改动
./uninstall.sh                 # 逐项撤销 install.sh；保留 .state（你的线程和历史）
./uninstall.sh --purge-state   # 另外删除 .state、bin/ 以及 Herdr 里 Loomr mod 的数据
```

Windows 10/11 x64（PowerShell）：

```powershell
.\uninstall.ps1 -DryRun       # 列出将删除的每一项，不做任何改动
.\uninstall.ps1               # 逐项撤销 install.ps1；保留 .state
.\uninstall.ps1 -PurgeState   # 另外删除 .state、bin\ 以及 Herdr 里 Loomr mod 的数据
```

它只删 Loomr 加过的东西：指向 Loomr 仓库（或已链接的 `loomr` mod）的符号链接、带 Loomr 自有标记的 `loomr-flockbook` 副本、`loomr guard` 钩子、`keys.json` 里的两条条目，以及存在时的 `com.local.loomr-serve` launchd 服务。聊天辅助程序 `flockbook-modfeed` 只有是 Loomr 装的、且之后没再装过 Flockbook 本体时才会删除。**它从不碰 Herdr 自带的 mod（包括 Flockbook 自己的 `mods/flockbook`）或你的任何其他文件。** 认不出的东西一律打印 `keep` 并原样保留。如果你创建过 `~/.config/loomr/config.json`，它也会保留。

在 Windows 上，`uninstall.ps1` 绝不递归穿过 junction：它用 `[System.IO.Directory]::Delete(path, false)` 只解开 Loomr 的 junction，目标检出原封不动；不指向 Loomr 检出（或 `loomr` mod）的 junction 会打印 `keep`。复制过去的 layout/theme 只有在 `.loomr-manifest.json` 中记录且 SHA-256 仍匹配时才删除，改过的文件保留。`flockbook-modfeed.exe` 只有存在 `.loomr-installed` 标记时才删除；如果 Flockbook 本体装了它（有 `flockbook\install.json`），二进制保留。`%USERPROFILE%\.local\bin` 里的 `loomr`/`loom`/`feed` 只在 `.loomr-bin-manifest.json` 记录时才删除；其他文件、Herdr 自带的 `mods\flockbook`、你的 layout/theme/`keys.json` 和 `~/.config/loomr/config.json` 全部保留。

## 基于与致谢

- **[Herdr](https://herdr.dev) 与 [`herdr-core`（`hc`）](https://github.com/herdrdev/herdr-core)**：持久终端运行时和桌面宿主，Loomr 的实时 agent 会话和原生 `loomr` mod 都跑在上面。
- **[Flockbook](https://github.com/minchenlee/flockbook)**，作者 Minchen Lee（MIT，见 [`mods/loomr/LICENSE`](mods/loomr/LICENSE)）：Loomr 原生 Herdr mod（`mods/loomr`）fork 自这个上游项目。`mods/loomr-flockbook` 是一份补丁，用你已安装的 Flockbook 构建出 Loomr 变体。Chat 还通过 Flockbook 的 `flockbook-modfeed` 辅助程序读取 agent 会话；缺少时由 `install.sh` 从 Flockbook 的 release 下载（Windows 上由 `install.ps1` 用 Bun 编译原生 `flockbook-modfeed.exe`，或下载并校验 `FLOCKBOOK_RELEASE_URL` 指向的 Windows release 资产）。
- **Loomr** 在此之上提供：只追加的线程账本（`feed-v2.jsonl`）、Lead/Worker 编排协议与 CLI、单 Lead 守卫、手机与 Web 工作台，以及 `scripts/harness.sh` 的 Golden Path 契约。

---

Agent 协议、事件字段与状态规则：[AGENT.md](AGENT.md)。
许可证：[MIT](LICENSE)，Copyright (c) 2026 victorGPT。
