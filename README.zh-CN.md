<p align="right"><a href="README.md">English</a> · <b>简体中文</b></p>

<p align="center"><img src="assets/loomr-logo.svg" width="160" alt="Loomr"></p>
<h2 align="center">给编码 Agent 铺设的高铁轨道——正因为每一毫米轨距、道岔和闭塞信号都提前锁死，四个模型才能把油门踩到底全速飞奔。</h2>
<p align="center">高铁能跑到 320 公里，不是靠司机小心慢开，而是靠脚下精密到毫米的轨道与自动闭塞信号。Loomr 用纯 JavaScript 铺好这套轨道：Claude、Codex、AGY 与 Pi 在各自沙箱股道里全速飞奔，真实测试信号灯自动放行下一区间，线上探针核验到站，你只需在手机上决定下一站去哪。</p>

<p align="center"><img src="assets/readme-hero.png" width="960" alt="Loomr 工作台：左侧是工作区与运行中的 worker，中间是与 Lead 的对话和待决卡片，右侧是线程列表"></p>

<p align="center">Loomr 把 <strong>Lauren Tan（<code>@poteto</code> / 土豆姐）</strong>的 <strong><code>pstack</code></strong> 纪律——<em>把教训写进结构，而非散文；先扎深，再并行</em>——落成你本机上 11,202 行纯 JavaScript。没有服务器集群，没有 Docker 堆栈，也没有靠大语言模型猜前方区间是否净空的监工。每个 worker 锁在独立 worktree 的 OS 沙箱股道里全速推进，一份单文件内嵌 SQLite WAL 数据库（<code>loomr.db</code>）把每项任务与 commit SHA、测试退出码和人工裁决逐一联锁。</p>

<p align="center">基于 <a href="https://herdr.dev">Herdr</a>（<a href="https://github.com/herdrdev/herdr-core"><code>hc</code></a>）构建 · 桌面 mod fork 自 <a href="https://github.com/minchenlee/flockbook">Flockbook</a>（MIT）· 内联 Mermaid 由 <a href="https://github.com/obsidianmd/pele">Pele</a> 渲染</p>

<p align="center"><a href="#实战走查"><b>实战走查</b></a> · <a href="#三分钟上手"><b>快速上手</b></a> · <a href="#工作原理"><b>工作原理</b></a> · <a href="#硬数字"><b>硬数字</b></a> · <a href="#常用命令"><b>常用命令</b></a> · <a href="#零残留卸载"><b>卸载</b></a></p>

<a id="实战走查"></a>
## 看一项任务怎么跑完

**1. 你只跟一位 Lead 对话，每个 worker 走各自的沙箱股道。** 打开桌面 Herdr 或手机 Web 驾驶舱，把目标告诉当前仓库的 Lead。守卫钩子拦住 Lead 改源码，也把单次读源码卡在 80 行以内。Lead 转而开一条 **thread**（带明确 `OWNS:` 路径清单的任务线程），在禁写隔离的独立 clone（macOS 用 `sandbox-exec`，Linux 用 `bwrap`）里拉起编码 Agent。worker 碰不到你的主工作区，也不能直写账本；它的回复落进本地 outbox，由宿主统一收割进 `loomr.db`。

<p align="center"><img src="assets/readme-mobile.png" width="320" alt="手机上的 Loomr：一张待决卡片，两个选项，其中一个标为推荐，下方是输入框"></p>

**2. 不可逆的取舍，直接落进你的口袋。** 常规进度默认折叠。一旦改动碰上关键文件、`L2` 门禁或互相冲突的需求，Loomr 就在 **Inbox** 停泊一张卡片，列出具体选项与 commit SHA；轻点一次即记账并唤醒全舰。手机端右下角的双区 **Radial Ring（径向环）** 把各工作区扇形铺在拇指边，下方紧贴 Focus 静音开关与明暗主题切换；桌面端则把 Focus 放在 Chat 顶栏。Markdown 消息里的 Mermaid 代码块经 [`obsidianmd/pele`](https://github.com/obsidianmd/pele) 直接渲染为贴合主题的内联 SVG。

<p align="center"><img src="assets/readme-ledger.png" width="900" alt="已验证线程事件链：intent、dispatched、progress，以及带命令、exit 0 和 commit SHA 的 evidence"></p>

**3. 拿证据说话，落地后继续盯着线上。** worker 用 `loomr submit` 一步收尾：提交改动、运行仓库验收脚本，只要标红就回滚提交。`loomr verify --thread <T> -- <command>` 在包含该提交的干净检出里亲自跑验收命令，把真实退出码与树状态记进 `loomr.db`（拒收未经实测的自报结果）；自主分支合入 `main` 前，202 行的 [`cli/kernel.js`](cli/kernel.js) 逐关核对 `OWNS`、测试真伪与 `main` 自己的测试集。改动触及敏感路径或汇合多条依赖时，线程留在 **OBSERVING**，等线上探针确认真实服务没出偏差才放行下游。

<a id="三分钟上手"></a>
## 三分钟上手

**方式一：让你的 Agent 亲手装。** 贴给 Claude Code、Codex、Antigravity（`agy`）或 Pi：

```text
帮我在这台机器上安装 Loomr，按顺序一步步来。任何一步失败或输出出现 "refuse:" 就停下来给我看输出。
1. 检查 `hc --version` 和 `bun --version`。缺少则安装：hc 用 `curl -fsSL https://releases.herdr.dev/core/install.sh | sh`，bun 按 https://bun.sh 安装，并提醒我若需桌面布局从 https://herdr.dev 装 Herdr 桌面应用。
2. 克隆 https://github.com/victorGPT/loomr.git 到 ~/loomr（若已是 Loomr 仓库则 `git pull --ff-only`），在 ~/loomr 里运行 `./install.sh`。
3. 确认 ~/.local/bin 在 PATH 中，运行 `loomr config` 并告诉我 Lead 和 worker 的 agent 与模型；若 worker 模型为 unset，先问我选哪个再用 `loomr config set worker.model <模型>` 保存。
4. 不要自己启动 Lead。把在 Herdr 终端里运行的完整命令给我：`cd <我的仓库> && loomr lead`（换默认 agent 时再加 --agent）。
```

**方式二：手动三步接线。** 需要 macOS/Linux、[Herdr](https://herdr.dev) + [`hc`](https://github.com/herdrdev/herdr-core)、[Bun](https://bun.sh)，以及 `claude`、`codex`、`agy`、`pi` 任一 CLI：

```sh
curl -fsSL https://releases.herdr.dev/core/install.sh | sh                                # 1. herdr-core（Herdr: herdr.dev，Bun: bun.sh）
cd ~ && git clone https://github.com/victorGPT/loomr.git && cd loomr && ./install.sh      # 2. CLI、Herdr mod、skills 与守卫钩子（~/.local/bin 在 PATH 中）
cd ~/your-repo && loomr init && loomr lead                                                # 3. 锁定 .loomr/contract.json 并在 Herdr 启动 Lead
```

桌面端在 Herdr 切到 `loomr` 布局；手机或浏览器运行 `loomr serve`（`http://127.0.0.1:4200` 或 `--host <tailnet IP>`）。

| 标签页 | 在这里做什么 |
| --- | --- |
| **Chat** | 与本仓 Lead 的 1:1 专线；常规回报与增量摘要默认折叠 |
| **Inbox** | 只放等你拍板的决策与 `L2` 门禁 |
| **Threads** | 账本里的全部任务，经 SQLite FTS5 秒搜，一键引用进 Chat |
| **Outline** | 按工作区隔离的大纲（`outlines/<repo>.md`），Lead 空闲时按序拉取排队条目 |

<details>
<summary><b><code>install.sh</code> 会在本机触及什么</b></summary>

- 编译 `bin/loomr` 并软链 `~/.local/bin/loomr`（`loom`、`feed`）。
- 软链 `layouts/loomr.json`、`mods/loomr`、`mods/spec01-panel` 至 `~/.config/herdr-app`，缺少时下载 SHA256 校验的 `flockbook-modfeed`。
- 为已装 CLI（`claude`、`agy`、`codex`、`pi`）挂载 `loomr guard` 钩子或扩展，并软链 `loomr` 与 `lead` skills。可重复执行，`./uninstall.sh` 逐项复原。

</details>

<details>
<summary><b>配置 Agent、具名 worker 档案与自主档位（<code>~/.config/loomr/config.json</code>）</b></summary>

### 配置你的 Agent 与模型

无配置时自动选 `PATH` 上首个可用 CLI。可直接改文件、跑 `loomr config set|apply`，或在 **Settings → Edit with Lead** 口述修改：

```json
{ "lead": { "agent": "claude", "model": "opus" }, "worker": { "agent": "claude", "model": "opus" } }
```
```json
{ "lead": { "agent": "codex" }, "worker": { "agent": "codex" } }
```
```json
{ "lead": { "agent": "agy" }, "worker": { "agent": "agy" } }
```
```json
{ "lead": { "agent": "agy" }, "worker": { "agent": "claude", "model": "opus" },
  "workers": [{ "name": "docs", "agent": "claude", "model": "sonnet", "when": "docs and small fixes" }, { "name": "deep", "agent": "codex" }],
  "auto": { "wip": 2, "l0": ["claude:opus"], "l1": ["claude:opus", "agy"] } }
```

优先级：CLI 参数 → `LOOMR_*` 环境变量 → `config.json` → `PATH`。`claude` worker 须指定 `model`；跨厂商错配启动前即拒绝（`pi` 通吃全厂商）；`decision.provider` 开启第五关可选单向刹车。用 `loomr config --schema` 查看完整规则。

</details>

<a id="工作原理"></a>
## 工作原理

### 把 `pstack` 原则写成可执行代码

Loomr 把 Lauren Tan（`@poteto` / 土豆姐）的 `pstack` 铁律写成拦得住捷径的程序：

| `pstack` 原则 | Loomr 里的可执行代码 |
| --- | --- |
| **把教训写进结构，而非散文**（*Inverted Trust Pyramid*） | [`cli/guard.js`](cli/guard.js) 用 `PreToolUse` / `Stop` 硬钩子封死 Lead 改文件；[`tests/layers.test.js`](tests/layers.test.js)、[`tests/acyclic.test.js`](tests/acyclic.test.js)、[`tests/purity.test.js`](tests/purity.test.js) 守住分层与纯度；2-strike 自动棘轮把反复踩坑压成回归测试。 |
| **拿证据说话，不看散文**（*Show Me Your Work*） | [`cli/kernel.js`](cli/kernel.js)（202 行）把精确命令、exit 0 与 `HEAD` SHA 对照 `main` 验真；线上 `OBSERVING` 探针（[`scripts/observe.sh`](scripts/observe.sh)）验过真实运行态再放行下游。 |
| **省上下文，少废话**（`/no-prose`） | SQLite 原生渐进披露（`brief --after <seq>`、30 行上限 `ls`、`show` 信号折叠 + `OWNS:`、不存副本的 FTS5 `snippet()`）、Lead 80 行源码读片上限与前缀缓存友好的提示词。 |
| **先扎深，再并行**（*100x invariants & property testing*） | `sandbox-exec` 与 `bwrap` 把 worker 关进私有 clone；默认拒绝 `OWNS:` 拦住越界改动；无锁 `orthogonalBatch` 并行合批正交分支；2,000 轮故障仿真（[`tests/dst.test.js`](tests/dst.test.js)：122,534 步、0 不变量违背）锤炼主循环。 |

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/architecture-dark.svg" />
    <img src="assets/architecture-light.svg" width="960" alt="Loomr 纯代码确定性控制面架构图" />
  </picture>
</p>

| 层级 | 它做什么 |
| --- | --- |
| **1. 单文件 SQLite WAL 账本（`loomr.db`）** | `events`、`blobs`、物化 `threads`/`verifies`/`seats`、`kv`、`notify_queue`、`locks` 与 `events_fts` 全部原子提交进单个 `bun:sqlite` WAL 文件——零 JSONL、零 `flock`、零 Docker 或 Redis。`HEAD` 绑定证明、一次性空闲看门狗与 ≤ 400 字节增量摘要（`[since last turn: ...]`）让 Lead 前缀缓存常热、不被琐事打断。 |
| **2. SQL 原生渐进披露** | **L0：** `loomr ls` 把过滤、排序与默认 30 行上限直接下推 SQL（`--limit 0` 或 `--json` 取全量）；`loomr brief --after <seq>` 只吐新行并附 `seq <N>` 游标。**L1：** `loomr show <T>` 把 `OWNS:` 与 `Dead ends:` 钉在开头，折叠被覆盖的 `progress`（`--kind progress` 展开）。**L2：** `loomr body <id>` 直读 `blobs`，`loomr search <q>` 走不存副本的 FTS5（`content=''`），以 C 级 `bm25()` 对英文词与中文 2-gram 排序并输出干净 `snippet()`——零 JS 全表扫描。 |
| **3. 无锁 `E4 → E0` 调谐器与零 LLM 合并** | 每 10 秒无状态重折叠一次，`launchFn` 在锁外拉起 worker，竞态或失败由 `abandon()` 善后。`L0` 单兵冲刺失败升格 `L1` 跨引擎赛马（先交真证者胜出，其余立停）；`L2` 停泊 Inbox。记忆化分支定界 `orthogonalBatch` 可交换合批正交分支（`loomr apply` 原子落库 DAG），落后 `main` 的分支经 `git merge-tree` 零 LLM 重判且不做盲目重试。 |
| **4. OS 沙箱与 202 行合并内核** | worker 在 `--no-hardlinks` 私有 clone 里受 macOS `sandbox-exec` 或 Linux `bwrap` 禁写约束，免 `-shm` 只读访问 `.state`，回复经宿主单写者 outbox 回写。[`cli/kernel.js`](cli/kernel.js) 过五关：三级路径策略（29 条关键路径）、默认拒绝 `OWNS`、Goodhart V2 测试防作弊 + `main` 测试、45 行 5D 健康流形（[`core/manifold.js`](core/manifold.js)），以及可选单向决策刹车。 |
| **5. 线上 `OBSERVING` 与 2-strike 自动棘轮** | [`.loomr/contract.json`](.loomr/contract.json) 的 `observe`、`observe_fanin`、`observe_paths` 把已验线程留在 `OBSERVING`，`loomr verify` 按真实 git diff 复核 `observe_paths`。`loomr serve` 为每个进入观察的 head 启动一次 [`scripts/observe.sh`](scripts/observe.sh)：**Boot Gate** 等 `/api/health` 跑上目标提交（或其后代）；**L1** 验 HTTP 接口、拒掉伪造 `Host` 头、跑 SQLite `PRAGMA quick_check` 与 FTS5、收活 SSE 帧并执行 CLI 查询；**L2** 在 diff 动到 `web/src/` 时跑无头 Playwright；随后 **30 秒 soak** 盯住 `errors_5xx` 与前端 `client_errors` 信标，通过交 `loomr observe ok`，异常交 `drift`（二次 drift 触发熔断进 Inbox）。反复踩坑由 2-strike 自动棘轮压成先红后绿的回归测试。 |
| **6. 一份纯核、两套驾驶舱与 `/v1` Bot** | 零 I/O 的 [`core/`](core)（2,289 行）同驱 CLI、原生 Herdr 桌面 mod、Tailscale Web/移动台（跨源 403、双区 Radial Ring、Focus 模式、`obsidianmd/pele` 内联 Mermaid SVG、`Edit with Lead` 配置）以及冻结的 `/v1` HTTP/SSE/无状态 MCP `2026-07-28` Bot 契约（5 动词、11 错误码、HMAC 签名 webhook；Bot 只转达，永不代批合并）。 |

<details>
<summary><b>仓库契约（<code>.loomr/contract.json</code> — 9 个字段、29 条关键路径、6 条观察路径）</b></summary>

[`cli/contract.js`](cli/contract.js) 永远只从 `main` 读这份文件，`.loomr/contract.json` 本身恒为 `critical`。`"require_setpoint": true` 要求每条线程都声明线上设定点；`"observe_fanin": true` 只约束依赖 2 个及以上线程的扇入任务；`"observe_paths"` 约束拥有或实际触及所列路径的线程（`loomr verify` 按真实 git diff 复核，`--setpoint` 把线程送入 `OBSERVING`）。`"observe": "./scripts/observe.sh"` 在每个已验 head 进入 `OBSERVING` 时自动启动一次。**Golden Path** 纪律：**Drift & Stop-the-line** 同提交修契约与测试，**Contract Ratcheting** 只紧不松，**Contract Pruning** 仅与测试同提交退场。

```json
{ "version": 1, "check": "./scripts/harness.sh check", "deliver": "./scripts/harness.sh ship --merge \"$LOOMR_BRANCH\" --retire", "probe": null,
  "observe": "./scripts/observe.sh", "require_setpoint": false, "observe_fanin": true,
  "observe_paths": ["cli/serve.js", "cli/orch-bridge.js", "cli/db.js", "cli/migrate.js", "web/src/chat.jsx", "web/src/data.js"],
  "critical": ["cli/guard.js", "cli/registry.js", "cli/policy.js", "core/policy.js", "cli/kernel.js", "cli/contract.js", "core/contract.js", "core/manifold.js", "cli/cache.js", "cli/confine.js", "cli/box.js", "cli/winbox.js", "scripts/harness.sh", "install.sh", "tests/acyclic.test.js", "tests/purity.test.js", "tests/layers.test.js", "tests/cache.test.js", "tests/dst.test.js", "tests/comments.test.js", "core/bot-contract.js", "core/bot-contract.lock.json", "tests/bot-contract.test.js", "tests/bot-redteam.test.js", "core/workspace.js", "tests/workspace-phase.test.js", "core/bot-spike.js", "tests/bot-webhook.test.js", "core/ledger.js", "core/reconciler.js", ".loomr/contract.json"] }
```

</details>

<a id="硬数字"></a>
> **Windows。** worker 在写入沙箱里运行，不需要管理员。它不限制读取、联网，也不拦截对本机其他服务的访问，不是完全隔离：见 [docs/windows-sandbox.md](docs/windows-sandbox.md)。 安装、升级、卸载用 `install.ps1` 和 `uninstall.ps1`：见 [docs/windows-install.zh-CN.md](docs/windows-install.zh-CN.md)。

## 硬数字

| 数字 | 实测内容 | 由谁把关 |
| --- | --- | --- |
| **11,202 行纯 JS** | `core/`（2,289 行，17 文件，零 I/O/时钟/随机）+ `cli/`（8,913 行，39 文件）；全部状态落在一个内嵌 SQLite WAL 文件（`loomr.db`） | [`tests/purity.test.js`](tests/purity.test.js)、[`cli/db.js`](cli/db.js) |
| **4 引擎，1 套 Harness** | Claude Code、Codex、AGY、Pi 共享 `L0`/`L1` 执行、Lead 禁改守卫与 80 行源码读片上限 | [`cli/reconciler.js`](cli/reconciler.js)、[`cli/guard.js`](cli/guard.js) |
| **1,875 通过 · 187/187 冒烟** | 115 个测试文件（140,002 条断言）、确定性 `web/dist/index.html` 构建与 187/187 浏览器冒烟，统一由 `./scripts/harness.sh check` 把关 | [`scripts/harness.sh`](scripts/harness.sh) |
| **3 × 2,000 轮 DST 仿真** | 自主调谐器（`122,534` 步、`26,690` 次故障、`1,395` 次崩溃、0 不变量违背）、不稳定 Bot webhook 与崩溃工作区 tick 的确定性故障仿真 | [`tests/dst.test.js`](tests/dst.test.js)、[`tests/bot-webhook.test.js`](tests/bot-webhook.test.js)、[`tests/workspace-phase.test.js`](tests/workspace-phase.test.js) |
| **不存副本的 FTS5 + CJK 2-gram** | 原生 C 级 `bm25()` + 干净 `snippet()` 检索 `events` 与 `blobs`，SQL 下推 `ls`（30 行上限）与无状态 `brief --after <seq>`——零 JS 全表扫描 | [`cli/db.js`](cli/db.js)、[`tests/search.test.js`](tests/search.test.js) |
| **~150 ms Biome lint** | 每次构建前扫完全部 249 个源文件（仅 correctness、suspicious、security 规则） | [`biome.json`](biome.json) |
| **0 · 0 · 0** | 环依赖、重复辅助函数、不带 URL 的散文注释全为零 | [`tests/acyclic.test.js`](tests/acyclic.test.js)、[`tests/layers.test.js`](tests/layers.test.js)、[`tests/comments.test.js`](tests/comments.test.js) |
| **202 + 45 行** | 五关合并内核（`cli/kernel.js`）+ 零 import 5D 健康流形（`core/manifold.js`） | [`cli/kernel.js`](cli/kernel.js)、[`core/manifold.js`](core/manifold.js) |
| **29 条关键 · 6 条观察路径** | 关键路径拒绝自主合并（须人工 `--ack-critical`）；`observe_paths` 与 `observe_fanin` 按真实 git diff 强制线上设定点 | [`.loomr/contract.json`](.loomr/contract.json) |
| **每次合并 0 次 LLM** | 落后 `main` 的分支经 `git merge-tree` 重判，正交分支由记忆化 `orthogonalBatch` 合批；仅真实文本冲突退回 | [`tests/reconciler.test.js`](tests/reconciler.test.js)、[`core/reconciler.js`](core/reconciler.js) |
| **5 动词 · 11 错误码** | 冻结的 `/v1` HTTP、SSE 与无状态 MCP `2026-07-28` Bot 契约 + HMAC 签名 webhook | [`tests/bot-redteam.test.js`](tests/bot-redteam.test.js) |
| **1 份纯核 · 2 套驾驶舱** | 同一份 `core/` 驱动 CLI、原生 Herdr 桌面 mod 与 Tailscale 移动/Web 工作台 | [`core/`](core) |

<a id="常用命令"></a>
## 常用命令

| 命令 | 做什么 |
| --- | --- |
| `loomr init` · `loomr lead [--agent <cli>] [--resume [<id>]]` | 生成 `.loomr/contract.json`；启动或复活本仓带守卫的 Lead |
| `loomr brief [--repo <r>] [--after <seq>]` | L0 SQL 索引简报，带无状态增量游标（`seq <N>` 尾标） |
| `loomr ls [--filter blocked\|live\|all] [--limit N]` | L0 SQL 下推线程列表（blocked 置顶，默认 30 行；`--limit 0` 或 `--json` 取全量） |
| `loomr show <T> [--since <id>] [--kind <k>] [--full]` | L1 详情：显式 `OWNS:`、`Dead ends:` 与信号折叠（`--kind progress` 展开） |
| `loomr body <id>` · `loomr search <q> [--repo <r>] [--all]` | L2 完整正文读取与不存副本 FTS5 `bm25()` + CJK 2-gram `snippet()` 检索 |
| `loomr post --repo <r> --title "..." --launch [--worker <p>\|--model <m>]` | 开线程并在 OS 沙箱 worktree 里拉起 worker |
| `loomr post --repo <r> --title "..." --auto --tier L0\|L1\|L2 --owns <p> [--setpoint "..."]` | 提交自主目标（可选线上设定点与 `--observe-window`） |
| `loomr apply [<file>\|-] [--dry-run]` | 原子提交已批准的多步 JSON DAG |
| `loomr reply <T> --kind evidence\|blocked\|decision\|progress\|reply` | 交证明、发 Inbox 审批卡或钉 `--dead-end`（沙箱内经 outbox 回写） |
| `loomr submit [<T>] -m "<msg>" --summary "<outcome>"` | worker 一步收尾：commit、跑仓库验收脚本并提交 `HEAD` 证明 |
| `loomr verify --thread <T> [--setpoint "..."] [--retire] -- <command>` | 在含 `head` 的干净检出里亲自跑验收命令并记下真实退出码（按真实 diff 复核 `observe_paths`）、跑自动棘轮并回收 |
| `loomr observe ok\|drift <T> --head <sha>` | 裁决 `OBSERVING` 设定点（`ok` 须带 `--summary` 加 `--witness` 或 `--url`；`drift` 退回返工） |
| `loomr auto status\|tick` · `auto hold\|resume <T>` · `auto pause\|unpause` | 查看或推进无锁调谐器、挂起目标或暂停整仓 |
| `loomr outline [read]` · `outline add <text> [--queue]` | 读或排队写入 `outlines/<repo>.md` |
| `loomr config [--schema]` · `config set <k> <v>` · `config apply` | 查看或原子更新 Agent、模型与档案配置 |
| `loomr bot add\|ls\|revoke` · `bot webhook set\|clear\|test <id>` | 管理外部 Bot 令牌与签名出站 webhook |
| `loomr serve [--host 127.0.0.1] [--port 4200]` | 启动 Web/移动驾驶舱、线上 `OBSERVING` 探针、大纲空闲拉取与 10 秒调谐循环 |

运行 `loomr --help` 查其余命令（`retire`、`ratchet`、`withdraw`、`supersede`、`prune`、`update`、`migrate` 及环境变量）。

<a id="零残留卸载"></a>
## 升级与卸载

```sh
# 升级（默认不检查新版本；要检查，在 ~/.config/loomr/config.json 里写 "update_repo": "<owner>/<repo>"）
cd ~/loomr && git pull && ./install.sh && loomr --version
launchctl kickstart -k gui/$(id -u)/com.local.loomr-serve     # 重载 Web 驾驶舱（launchd 服务）

# 仅一次：.state 里还有 feed-v2.jsonl 时（Loomr 现仅读 loomr.db）
launchctl bootout gui/$(id -u)/com.local.loomr-serve          # 先停掉 loomr serve
loomr migrate                                                 # 复制、校验、换上 loomr.db；旧文件移进备份目录
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.local.loomr-serve.plist
loomr migrate --rollback <backupDir>                          # 撤销：旧文件逐字节还原

# 零残留卸载（Herdr 自带 mod 与 ~/.config/loomr/config.json 原封不动）
./uninstall.sh --dry-run       # 预演将移除或恢复的每一项，不改文件
./uninstall.sh                 # 逐项撤销 install.sh；保留 .state
./uninstall.sh --purge-state   # 连同 .state、bin/ 与 Herdr 里 Loomr mod 数据一并清空
```

## 致谢

- **Lauren Tan（`@poteto` / 土豆姐）—— `pstack`** —— Loomr「教训写进结构、先扎深再并行」控制面背后的工程方法论。
- **[Herdr](https://herdr.dev) 与 [`herdr-core`（`hc`）](https://github.com/herdrdev/herdr-core)** —— 持久终端运行时与桌面宿主，承载实时 Agent 会话与原生 `loomr` mod。
- **[Flockbook](https://github.com/minchenlee/flockbook)**，作者 Minchen Lee（MIT，[`mods/loomr/LICENSE`](mods/loomr/LICENSE)）—— 原生 `mods/loomr` 的上游基石及 SHA256 校验的 `flockbook-modfeed` 辅助程序。
- **[Kubai Icons](https://github.com/kubai087/kubai-icons)**，作者 Kubai087 —— 桌面端与 Web 共用的线性图标系统。
- **[Pele（`obsidianmd/pele`）](https://github.com/obsidianmd/pele)** —— Web 驾驶舱里贴合主题的内联 Mermaid 转 SVG 渲染器。
- **[lody.ai](https://lody.ai)** —— 键盘优先大纲工作流的灵感来源。
- **[Amp](https://ampcode.com)** —— 具名提示词与固定一键按钮的灵感来源。
- **[MiniMax Code](https://arxiv.org/abs/2612.13801)** —— 前缀缓存友好的提示词布局与 harness 效率工程，经 [@\_changyo\_](https://x.com/_changyo_/status/2133782160532210029) 分享而知。
- **[@realwezzard](https://x.com/realwezzard/status/2133202305172586791)** —— 无状态动态 Lead 寻址思路。
- **[@javsolgar](https://x.com/javsolgar/status/2133109881901130228)** —— 受控自主路由与决策模型委派思路。
- **[@syeerzy](https://x.com/syeerzy/status/2133493494303916538)** —— 5 维健康流形、Merkle 动作缓存与正交并发思路。
- **[@teach\_fireworks](https://x.com/teach_fireworks/status/2133505979832779212)** —— HITL 版本化审批：把人工签核绑定到不可变快照。
- **[@huangruiteng](https://x.com/huangruiteng/status/2133913552016851294)** —— Agent 优先、不打断人的 Inbox 思路。

Agent 协议与不变量：[AGENT.md](AGENT.md) · 许可证：[MIT](LICENSE)，Copyright (c) 2026 victorGPT。
